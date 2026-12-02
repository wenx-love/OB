import { _ as _traverse, l as libExports$1, a as libExports$2, p as parseCode, r as requireLib, g as getDefaultExportFromCjs, b as requireNodes } from "./parser-BkVF2QPK.js";
const traverse$3 = typeof _traverse === "function" ? _traverse : _traverse.default;
function entryPositionOf(fn) {
  if (!libExports$1.isBlockStatement(fn.body) || !fn.body.loc) return null;
  const end = fn.body.loc.end;
  const first = fn.body.body[0];
  const loc = first && first.loc ? first.loc.start : { line: end.line, column: Math.max(0, end.column - 1) };
  return { lineNumber: loc.line - 1, columnNumber: loc.column };
}
const functionIndex = /* @__PURE__ */ new WeakMap();
const callIndex = /* @__PURE__ */ new WeakMap();
function findFunctionPathsByEntry(ast, entry) {
  let idx = functionIndex.get(ast);
  if (!idx) {
    const built = /* @__PURE__ */ new Map();
    traverse$3(ast, {
      Function(path) {
        const p = entryPositionOf(path.node);
        if (!p) return;
        const k = p.lineNumber + ":" + p.columnNumber;
        const list = built.get(k);
        if (list) list.push(path);
        else built.set(k, [path]);
      }
    });
    functionIndex.set(ast, built);
    idx = built;
  }
  return [...idx.get(entry.lineNumber + ":" + entry.columnNumber) ?? []];
}
function resolveFunctionName(path) {
  const node = path.node;
  const parent = path.parent;
  if (libExports$1.isFunctionDeclaration(node)) return node.id?.name ?? null;
  if (libExports$1.isVariableDeclarator(parent) && parent.init === node && libExports$1.isIdentifier(parent.id)) return parent.id.name;
  if (libExports$1.isAssignmentExpression(parent) && parent.right === node) {
    if (libExports$1.isIdentifier(parent.left)) return parent.left.name;
    if (libExports$1.isMemberExpression(parent.left) && libExports$1.isIdentifier(parent.left.property)) return parent.left.property.name;
    return null;
  }
  if (libExports$1.isObjectProperty(parent) && parent.value === node) {
    if (libExports$1.isIdentifier(parent.key)) return parent.key.name;
    if (libExports$1.isStringLiteral(parent.key)) return parent.key.value;
  }
  return null;
}
function findCallPathsAt(ast, pos) {
  const hits = findCallPathsAtRaw(ast, pos);
  if (hits.length < 2 || hits.some((h) => h.kind !== "call-start")) return hits;
  const plain = hits.filter((h) => libExports$1.isIdentifier(h.path.node.callee));
  return plain.length === 1 ? plain : hits;
}
function findCallPathsAtRaw(ast, pos) {
  let idx = callIndex.get(ast);
  if (!idx) {
    const built = /* @__PURE__ */ new Map();
    const add = (k, hit) => {
      const list = built.get(k);
      if (list) list.push(hit);
      else built.set(k, [hit]);
    };
    traverse$3(ast, {
      CallExpression(path) {
        const n = path.node;
        const s0 = n.loc?.start;
        if (s0) add(s0.line + ":" + s0.column, { path, kind: "call-start" });
        const c = n.callee;
        if (libExports$1.isMemberExpression(c) && !c.computed && c.property.loc) add(c.property.loc.start.line + ":" + c.property.loc.start.column, { path, kind: "member-property" });
      }
    });
    callIndex.set(ast, built);
    idx = built;
  }
  return [...idx.get(pos.lineNumber + 1 + ":" + pos.columnNumber) ?? []];
}
const TIME_GLOBALS = /* @__PURE__ */ new Set(["Date", "performance"]);
const ENV_GLOBALS = /* @__PURE__ */ new Set(["document", "navigator", "location", "localStorage", "sessionStorage", "history"]);
const IO_GLOBALS = /* @__PURE__ */ new Set(["fetch", "XMLHttpRequest", "WebSocket", "setTimeout", "setInterval", "requestAnimationFrame", "console", "alert", "confirm", "prompt"]);
const MUTATING_METHODS = /* @__PURE__ */ new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "delete", "add", "clear"]);
const MAX_PER_LIST = 20;
const PURE_GLOBAL_CALLS = /* @__PURE__ */ new Set(["atob", "btoa", "parseInt", "parseFloat", "isNaN", "isFinite", "String", "Number", "Boolean", "BigInt", "Array", "Object", "Symbol", "RegExp", "Error", "TypeError", "RangeError", "decodeURIComponent", "encodeURIComponent", "decodeURI", "encodeURI", "escape", "unescape"]);
function rootOf(node) {
  let cur = node;
  while (cur && (libExports$1.isMemberExpression(cur) || libExports$1.isOptionalMemberExpression(cur))) cur = cur.object;
  if (cur && (libExports$1.isIdentifier(cur) || libExports$1.isThisExpression(cur))) return cur;
  return null;
}
function collectSelfNames(fnPath) {
  const names = /* @__PURE__ */ new Set();
  const node = fnPath.node;
  const parent = fnPath.parent;
  if ((libExports$1.isFunctionDeclaration(node) || libExports$1.isFunctionExpression(node)) && node.id) names.add(node.id.name);
  if (libExports$1.isVariableDeclarator(parent) && parent.init === node && libExports$1.isIdentifier(parent.id)) names.add(parent.id.name);
  if (libExports$1.isAssignmentExpression(parent) && parent.right === node) {
    if (libExports$1.isIdentifier(parent.left)) names.add(parent.left.name);
    else if (libExports$1.isMemberExpression(parent.left) && libExports$1.isIdentifier(parent.left.property)) names.add(parent.left.property.name);
  }
  return names;
}
function analyzeFunctionFeatures(fnPath) {
  const blocking = [];
  const notes = [];
  const selfNames = collectSelfNames(fnPath);
  const calledScriptFns = /* @__PURE__ */ new Set();
  const calledUnbound = /* @__PURE__ */ new Set();
  const add = (list, category, message, node) => {
    if (list.length >= MAX_PER_LIST) return;
    const loc = node.loc?.start;
    list.push({ category, message, line: loc?.line ?? 0, column: loc?.column ?? 0 });
  };
  const isLocal = (b) => {
    for (let p = b.scope.path; p; p = p.parentPath) {
      if (p.node === fnPath.node) return true;
    }
    return false;
  };
  const localClassOf = (fn) => {
    if (fn.node === fnPath.node || !fn.findParent((q) => q.node === fnPath.node)) return false;
    let name = null;
    let scope = fn.scope.parent;
    const par = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) {
      name = fn.node.id.name;
      scope = fn.parentPath?.scope ?? scope;
    } else if (par?.isVariableDeclarator() && par.node.init === fn.node && libExports$1.isIdentifier(par.node.id)) {
      name = par.node.id.name;
      scope = par.scope;
    } else if (par?.isAssignmentExpression({ operator: "=" }) && par.node.right === fn.node && libExports$1.isMemberExpression(par.node.left)) {
      const obj = par.node.left.object;
      if (libExports$1.isMemberExpression(obj) && libExports$1.isIdentifier(obj.object) && libExports$1.isIdentifier(obj.property, { name: "prototype" }) && !obj.computed) {
        name = obj.object.name;
        scope = par.scope;
      }
    }
    if (!name || !scope) return false;
    const b = scope.getBinding(name);
    if (!b || !isLocal(b) || b.constantViolations.length > 0) return false;
    return b.referencePaths.every((r) => {
      const pp = r.parentPath;
      if (pp?.isNewExpression() && pp.node.callee === r.node) return true;
      return !!pp?.isMemberExpression() && pp.node.object === r.node && !pp.node.computed && libExports$1.isIdentifier(pp.node.property, { name: "prototype" });
    });
  };
  const checkWrite = (root, viaMember, p, node, how) => {
    if (!root) return;
    if (libExports$1.isThisExpression(root)) {
      const owner = p.findParent((q) => q.isFunction() && !q.isArrowFunctionExpression());
      if (owner && localClassOf(owner)) {
        add(notes, "self-memoization", `${how}：写入函数内 new 出来的对象（局部构造函数的 this），不影响函数外部`, node);
        return;
      }
      add(blocking, "outer-state-write", `${how}：写入 this 上的状态`, node);
      return;
    }
    const b = p.scope.getBinding(root.name);
    if (b && isLocal(b)) return;
    if (selfNames.has(root.name)) {
      add(notes, "self-memoization", `${how}：写入函数自身 ${root.name} 的缓存或属性（常见的解码结果缓存写法）`, node);
      return;
    }
    if (!b) add(blocking, "global-write", `${how}：写入全局 ${root.name}${viaMember ? " 的属性" : ""}`, node);
    else add(blocking, "outer-state-write", `${how}：写入函数外部变量 ${root.name}${viaMember ? " 的属性" : ""}`, node);
  };
  fnPath.traverse({
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const name = p.node.name;
      if (p.scope.getBinding(name)) return;
      if (TIME_GLOBALS.has(name)) add(blocking, "time-source", `引用了全局 ${name}（时间来源）`, p.node);
      else if (name === "crypto") add(blocking, "random-source", "引用了全局 crypto（随机来源）", p.node);
      else if (ENV_GLOBALS.has(name)) add(blocking, "environment-read", `读取了运行环境 ${name}`, p.node);
      else if (IO_GLOBALS.has(name)) add(blocking, "io", `使用了全局 ${name}（有外部副作用）`, p.node);
    },
    MemberExpression(p) {
      const n = p.node;
      if (!libExports$1.isIdentifier(n.object, { name: "Math" }) || p.scope.getBinding("Math")) return;
      const prop = n.computed ? libExports$1.isStringLiteral(n.property) ? n.property.value : null : libExports$1.isIdentifier(n.property) ? n.property.name : null;
      if (prop === "random") add(blocking, "random-source", "调用了 Math.random（随机来源）", n);
    },
    AssignmentExpression(p) {
      const left = p.node.left;
      if (libExports$1.isMemberExpression(left) || libExports$1.isOptionalMemberExpression(left)) checkWrite(rootOf(left), true, p, p.node, "赋值");
      else if (libExports$1.isIdentifier(left)) checkWrite(left, false, p, p.node, "赋值");
      else for (const id of Object.values(libExports$1.getBindingIdentifiers(left))) checkWrite(id, false, p, p.node, "解构赋值");
    },
    UpdateExpression(p) {
      const arg = p.node.argument;
      if (libExports$1.isMemberExpression(arg) || libExports$1.isOptionalMemberExpression(arg)) checkWrite(rootOf(arg), true, p, p.node, "自增自减");
      else if (libExports$1.isIdentifier(arg)) checkWrite(arg, false, p, p.node, "自增自减");
    },
    UnaryExpression(p) {
      if (p.node.operator !== "delete") return;
      const arg = p.node.argument;
      if (libExports$1.isMemberExpression(arg) || libExports$1.isOptionalMemberExpression(arg)) checkWrite(rootOf(arg), true, p, p.node, "delete");
    },
    CallExpression(p) {
      const callee = p.node.callee;
      if (libExports$1.isMemberExpression(callee)) {
        const prop = callee.computed ? libExports$1.isStringLiteral(callee.property) ? callee.property.value : null : libExports$1.isIdentifier(callee.property) ? callee.property.name : null;
        if (prop && MUTATING_METHODS.has(prop)) checkWrite(rootOf(callee.object), true, p, p.node, `调用 .${prop}()`);
      } else if (libExports$1.isIdentifier(callee)) {
        const b = p.scope.getBinding(callee.name);
        if (b && !isLocal(b)) calledScriptFns.add(callee.name);
        else if (!b && !PURE_GLOBAL_CALLS.has(callee.name) && !TIME_GLOBALS.has(callee.name) && !ENV_GLOBALS.has(callee.name) && !IO_GLOBALS.has(callee.name) && callee.name !== "crypto") calledUnbound.add(callee.name);
      }
    }
  });
  if (calledScriptFns.size > 0) {
    add(notes, "calls-script-function", `调用了脚本内其他函数：${Array.from(calledScriptFns).slice(0, 8).join(", ")}（静态检查不追踪它们的内部行为）`, fnPath.node);
  }
  if (calledUnbound.size > 0) {
    add(notes, "calls-script-function", `调用了没有声明的全局函数：${Array.from(calledUnbound).slice(0, 8).join(", ")}（无法分析它们的行为）`, fnPath.node);
  }
  return { blocking, notes, calledScriptFunctions: Array.from(calledScriptFns), calledUnboundFunctions: Array.from(calledUnbound) };
}
function analyzeCallDeterminism(path, decoders) {
  const callee = path.node.callee;
  if (!libExports$1.isIdentifier(callee)) {
    return { deterministic: false, reason: "callee is not an identifier" };
  }
  const decoder = decoders.find((d) => d.name === callee.name);
  if (!decoder) {
    return { deterministic: false, reason: `"${callee.name}" is not a known decoder` };
  }
  const args = path.node.arguments;
  for (let i = 0; i < args.length; i++) {
    if (!isStaticValue(args[i])) {
      return {
        deterministic: false,
        reason: `argument ${i} is not a static literal (type: ${args[i].type})`
      };
    }
  }
  return {
    deterministic: true,
    reason: `all arguments are static, callee "${callee.name}" is a confirmed decoder`
  };
}
function isStaticValue(node) {
  if (libExports$1.isStringLiteral(node)) return true;
  if (libExports$1.isNumericLiteral(node)) return true;
  if (libExports$1.isBooleanLiteral(node)) return true;
  if (libExports$1.isNullLiteral(node)) return true;
  if (libExports$1.isUnaryExpression(node, { operator: "-" }) && libExports$1.isNumericLiteral(node.argument)) return true;
  if (libExports$1.isUnaryExpression(node, { operator: "!" }) && isStaticValue(node.argument)) return true;
  if (libExports$1.isUnaryExpression(node, { operator: "typeof" }) && isStaticValue(node.argument)) return true;
  if (libExports$1.isUnaryExpression(node, { operator: "void" }) && libExports$1.isNumericLiteral(node.argument) && node.argument.value === 0) return true;
  if (libExports$1.isBinaryExpression(node) && isStaticValue(node.left) && isStaticValue(node.right)) return true;
  if (libExports$1.isLogicalExpression(node) && isStaticValue(node.left) && isStaticValue(node.right)) return true;
  if (libExports$1.isConditionalExpression(node) && isStaticValue(node.test) && isStaticValue(node.consequent) && isStaticValue(node.alternate)) return true;
  if (libExports$1.isTemplateLiteral(node) && node.expressions.length === 0) return true;
  return false;
}
const EVAL_FAIL = Symbol("EVAL_FAIL");
function safeStaticEval(node) {
  if (libExports$1.isStringLiteral(node)) return node.value;
  if (libExports$1.isNumericLiteral(node)) return node.value;
  if (libExports$1.isBooleanLiteral(node)) return node.value;
  if (libExports$1.isNullLiteral(node)) return null;
  if (libExports$1.isUnaryExpression(node, { operator: "void" }) && libExports$1.isNumericLiteral(node.argument) && node.argument.value === 0) return void 0;
  if (libExports$1.isUnaryExpression(node, { operator: "-" })) {
    const val = safeStaticEval(node.argument);
    if (typeof val === "number") return -val;
    return EVAL_FAIL;
  }
  if (libExports$1.isUnaryExpression(node, { operator: "+" })) {
    const val = safeStaticEval(node.argument);
    if (typeof val === "number") return +val;
    if (typeof val === "string") return +val;
    if (typeof val === "boolean") return +val;
    return EVAL_FAIL;
  }
  if (libExports$1.isUnaryExpression(node, { operator: "!" })) {
    const val = safeStaticEval(node.argument);
    if (val === EVAL_FAIL) return EVAL_FAIL;
    return !val;
  }
  if (libExports$1.isUnaryExpression(node, { operator: "typeof" })) {
    const val = safeStaticEval(node.argument);
    if (val === EVAL_FAIL) return EVAL_FAIL;
    return typeof val;
  }
  if (libExports$1.isBinaryExpression(node)) {
    const left = safeStaticEval(node.left);
    const right = safeStaticEval(node.right);
    if (left === EVAL_FAIL || right === EVAL_FAIL) return EVAL_FAIL;
    return evalBinary(node.operator, left, right);
  }
  if (libExports$1.isLogicalExpression(node)) {
    const left = safeStaticEval(node.left);
    if (left === EVAL_FAIL) return EVAL_FAIL;
    if (node.operator === "&&") return left ? safeStaticEval(node.right) : left;
    if (node.operator === "||") return left ? left : safeStaticEval(node.right);
    if (node.operator === "??") return left === null || left === void 0 ? safeStaticEval(node.right) : left;
    return EVAL_FAIL;
  }
  if (libExports$1.isConditionalExpression(node)) {
    const test = safeStaticEval(node.test);
    if (test === EVAL_FAIL) return EVAL_FAIL;
    return test ? safeStaticEval(node.consequent) : safeStaticEval(node.alternate);
  }
  if (libExports$1.isTemplateLiteral(node) && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? EVAL_FAIL;
  }
  if (libExports$1.isSequenceExpression(node)) {
    let lastVal = void 0;
    for (const expr of node.expressions) {
      const val = safeStaticEval(expr);
      if (val === EVAL_FAIL) return EVAL_FAIL;
      lastVal = val;
    }
    return lastVal;
  }
  if (libExports$1.isArrayExpression(node)) {
    for (const el of node.elements) {
      if (el === null) {
        continue;
      }
      if (libExports$1.isSpreadElement(el)) return EVAL_FAIL;
      const val = safeStaticEval(el);
      if (val === EVAL_FAIL) return EVAL_FAIL;
    }
    return EVAL_FAIL;
  }
  if (libExports$1.isObjectExpression(node)) {
    for (const prop of node.properties) {
      if (libExports$1.isSpreadElement(prop)) return EVAL_FAIL;
      if (!libExports$1.isObjectProperty(prop)) return EVAL_FAIL;
      if (prop.computed) return EVAL_FAIL;
      if (libExports$1.isIdentifier(prop.key)) {
        prop.key.name;
      } else if (libExports$1.isStringLiteral(prop.key)) {
        prop.key.value;
      } else {
        return EVAL_FAIL;
      }
      const val = safeStaticEval(prop.value);
      if (val === EVAL_FAIL) return EVAL_FAIL;
    }
    return EVAL_FAIL;
  }
  if (libExports$1.isMemberExpression(node)) {
    return EVAL_FAIL;
  }
  return EVAL_FAIL;
}
function evalBinary(op, left, right) {
  if (left === EVAL_FAIL || right === EVAL_FAIL) return EVAL_FAIL;
  switch (op) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return right === 0 ? EVAL_FAIL : left / right;
    case "%":
      return right === 0 ? EVAL_FAIL : left % right;
    case "**":
      return left ** right;
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "==":
      return left == right;
    case "!=":
      return left != right;
    case "<":
      return left < right;
    case ">":
      return left > right;
    case "<=":
      return left <= right;
    case ">=":
      return left >= right;
    case "|":
      return left | right;
    case "&":
      return left & right;
    case "^":
      return left ^ right;
    case "<<":
      return left << right;
    case ">>":
      return left >> right;
    case ">>>":
      return left >>> right;
    default:
      return EVAL_FAIL;
  }
}
function tryStaticEval(node) {
  const result = safeStaticEval(node);
  if (result === EVAL_FAIL) return null;
  return { value: result, type: typeof result };
}
const MAX_HELPER_DEPTH = 3;
function fmtValue(v) {
  if (!v) return "(无)";
  if (v.type === "undefined") return "undefined";
  if (v.type === "null") return "null";
  if (v.type === "string") {
    const s = String(v.value ?? "");
    return JSON.stringify(s.length > 40 ? s.slice(0, 40) + "…" : s);
  }
  if (v.unserializable) return v.unserializable;
  if (v.value !== void 0) return String(v.value);
  return v.description ?? v.type;
}
function replacementOf(v) {
  if (v && v.type === "string" && typeof v.value === "string" && !v.truncated) return { type: "StringLiteral", value: v.value, text: JSON.stringify(v.value) };
  if (v && v.type === "number" && typeof v.value === "number" && Number.isFinite(v.value) && v.value >= 0 && !Object.is(v.value, -0)) return { type: "NumericLiteral", value: v.value, text: String(v.value) };
  if (v && v.type === "boolean" && typeof v.value === "boolean") return { type: "BooleanLiteral", value: v.value, text: String(v.value) };
  if (v && v.type === "null") return { type: "NullLiteral", value: null, text: "null" };
  return { error: { code: "unsupported-return-value", message: `返回值 ${fmtValue(v)}（${v ? v.type : "无"}）不能安全表示为字面量：当前只支持字符串、非负有限数字、布尔值和 null` } };
}
const SEMANTIC_DIRECTIVES = /* @__PURE__ */ new Set(["use strict", "use asm"]);
function replacementParentProblem(node, parent, value) {
  if (libExports$1.isNewExpression(parent) && parent.callee === node || libExports$1.isTaggedTemplateExpression(parent) && parent.tag === node) {
    return { code: "unexpected-parent", message: `父节点是 ${parent.type}，替换为字面量会改变语义` };
  }
  if (libExports$1.isExpressionStatement(parent) && typeof value === "string" && SEMANTIC_DIRECTIVES.has(value)) {
    return { code: "unexpected-parent", message: `字符串 ${JSON.stringify(value)} 替换到表达式语句位置会变成指令序言（directive），可能让整个函数或脚本改变严格模式等语义，而替换后的整体解析校验拦不住` };
  }
  return null;
}
function literalTextOf(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 && !Object.is(value, -0) ? String(value) : null;
  if (typeof value === "boolean") return String(value);
  if (value === null) return "null";
  return null;
}
function functionOfBinding(binding) {
  if (!binding) return null;
  const p = binding.path;
  if (p.isFunctionDeclaration()) return p;
  if (p.isVariableDeclarator()) {
    const init = p.get("init");
    if (init && init.node && init.isFunction()) return init;
  }
  return null;
}
function reassignedOutside(binding, fn) {
  return binding.constantViolations.some((v) => !v.findParent((p) => p.node === fn.node));
}
function initOnlyHost(wBinding) {
  if (!wBinding || !wBinding.path.isFunctionDeclaration() || wBinding.constantViolations.length > 0) return null;
  let host = null;
  for (const ref of wBinding.referencePaths) {
    const par = ref.parentPath;
    if (par?.isUnaryExpression({ operator: "typeof" })) continue;
    if (!par?.isCallExpression() || par.node.callee !== ref.node) return null;
    const fp = ref.getFunctionParent();
    if (!fp) return null;
    if (!host) host = fp;
    else if (host.node !== fp.node) return null;
  }
  if (!host || !host.isFunctionDeclaration() || !host.node.id) return null;
  const name = host.node.id.name;
  const hb = host.parentPath?.scope.getBinding(name);
  if (!hb || hb.path.node !== host.node || hb.constantViolations.length !== 1) return null;
  const v = hb.constantViolations[0];
  if (!v.isAssignmentExpression({ operator: "=" }) || !libExports$1.isFunction(v.node.right) || v.getFunctionParent()?.node !== host.node) return null;
  return name;
}
function writtenOnlyAtInit(v) {
  const wf = v.getFunctionParent();
  if (!wf || !wf.isFunctionDeclaration() || !wf.node.id) return false;
  return initOnlyHost(wf.parentPath?.scope.getBinding(wf.node.id.name)) !== null;
}
function helperProblems(fn, depth, seen2, out) {
  const feats = analyzeFunctionFeatures(fn);
  for (const name of feats.calledUnboundFunctions) out.unresolved.push(`${name}（未声明的全局函数，无法分析其行为）`);
  for (const name of feats.calledScriptFunctions) {
    const binding = fn.scope.getBinding(name);
    const hp = functionOfBinding(binding);
    if (!binding || !hp) {
      out.unresolved.push(`${name}（无法解析为函数声明）`);
      continue;
    }
    if (reassignedOutside(binding, hp)) {
      out.unresolved.push(`${name}（在函数外被重新赋值）`);
      continue;
    }
    if (seen2.has(hp.node)) continue;
    seen2.add(hp.node);
    const host = initOnlyHost(binding);
    if (host !== null && libExports$1.isFunctionDeclaration(fn.node) && fn.node.id?.name === host) {
      out.analyzed.push(`${name}（只在 ${host} 第一次调用时执行一次）`);
      continue;
    }
    const hf = analyzeFunctionFeatures(hp);
    if (hf.blocking.length > 0) {
      out.blocking.push(`${name}：${hf.blocking[0].message}`);
      continue;
    }
    out.analyzed.push(name);
    if (hf.calledScriptFunctions.length > 0 || hf.calledUnboundFunctions.length > 0) {
      if (depth > 1) helperProblems(hp, depth - 1, seen2, out);
      else out.unresolved.push(`${name}（内部调用超出分析深度 ${MAX_HELPER_DEPTH}）`);
    }
  }
}
function insideFn(p, fn) {
  for (let c = p; c; c = c.parentPath) {
    if (c.node === fn.node) return true;
  }
  return false;
}
const helperCache = /* @__PURE__ */ new WeakMap();
function helperReportFor(fn, depth) {
  let byDepth = helperCache.get(fn.node);
  if (!byDepth) {
    byDepth = /* @__PURE__ */ new Map();
    helperCache.set(fn.node, byDepth);
  }
  let r = byDepth.get(depth);
  if (!r) {
    r = { analyzed: [], unresolved: [], blocking: [] };
    helperProblems(fn, depth, /* @__PURE__ */ new Set([fn.node]), r);
    byDepth.set(depth, r);
  }
  return { analyzed: [...r.analyzed], unresolved: [...r.unresolved], blocking: [...r.blocking] };
}
const outerCache = /* @__PURE__ */ new WeakMap();
function outerMutableReadsFor(fn) {
  let r = outerCache.get(fn.node);
  if (!r) {
    r = outerMutableReads(fn);
    outerCache.set(fn.node, r);
  }
  return [...r];
}
function outerMutableReads(fn) {
  const found = /* @__PURE__ */ new Map();
  const checked = /* @__PURE__ */ new Set();
  fn.traverse({
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const name = p.node.name;
      if (checked.has(name)) return;
      checked.add(name);
      const b = p.scope.getBinding(name);
      if (!b || insideFn(b.scope.path, fn)) return;
      const owner = functionOfBinding(b);
      const exempt = (x) => insideFn(x, fn) || owner !== null && insideFn(x, owner);
      for (const v of b.constantViolations) {
        if (!exempt(v) && !writtenOnlyAtInit(v)) {
          found.set(name, `外部变量 ${name} 在函数外被重新赋值`);
          return;
        }
      }
      for (const ref of b.referencePaths) {
        if (exempt(ref)) continue;
        const m = ref.parentPath;
        if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== ref.node) continue;
        const g = m.parentPath;
        if (!g) continue;
        let how = null;
        if (g.isAssignmentExpression() && g.node.left === m.node) how = "属性赋值";
        else if (g.isUpdateExpression()) how = "自增自减";
        else if (g.isUnaryExpression({ operator: "delete" })) how = "delete";
        else if (g.isCallExpression() && g.node.callee === m.node) {
          const mm = m.node;
          const prop = mm.computed ? libExports$1.isStringLiteral(mm.property) ? mm.property.value : null : libExports$1.isIdentifier(mm.property) ? mm.property.name : null;
          if (prop && MUTATING_METHODS.has(prop)) how = `调用 .${prop}()`;
        }
        if (how) {
          found.set(name, `外部变量 ${name} 在函数外被修改（${how}）`);
          return;
        }
      }
    }
  });
  return Array.from(found.values());
}
const STATIC_TYPES = ["string", "number", "boolean", "null", "undefined"];
function showStatic(v) {
  return typeof v === "string" ? JSON.stringify(v) : String(v);
}
function checkArgValues(values, rts) {
  if (values.length > rts.length) return { ok: false, code: "extra-arguments", message: `经包装函数算出 ${values.length} 个实参，记录里只有 ${rts.length} 个` };
  for (let i = 0; i < rts.length; i++) {
    const sv = values[i];
    const st = sv === null ? "null" : typeof sv;
    const rt = rts[i];
    const rv = rt.type === "undefined" ? void 0 : rt.type === "null" ? null : rt.value;
    if (rt.type !== st || !Object.is(rv, sv)) return { ok: false, code: "argument-mismatch", message: `参数[${i}] 经包装函数算出 ${showStatic(sv)}，记录里是 ${fmtValue(rt)}：参数与调用点不匹配` };
  }
  return { ok: true };
}
function checkArg(node, rt, i) {
  let sv;
  let st;
  if (node === void 0) {
    sv = void 0;
    st = "undefined";
  } else {
    const r = libExports$1.isSpreadElement(node) ? null : tryStaticEval(node);
    if (!r) return { ok: false, code: "dynamic-arguments", message: `参数[${i}] 不是字面量（${node.type}）：同一调用点在别的运行状态下参数可能不同，不能固定替换` };
    sv = r.value;
    st = sv === null ? "null" : typeof sv;
    if (!STATIC_TYPES.includes(st)) return { ok: false, code: "dynamic-arguments", message: `参数[${i}] 的静态值类型是 ${st}，不支持` };
  }
  const rv = rt.type === "undefined" ? void 0 : rt.type === "null" ? null : rt.value;
  if (rt.type !== st || !Object.is(rv, sv)) {
    return { ok: false, code: "argument-mismatch", message: `参数[${i}] 在源码里是 ${showStatic(sv)}，运行时捕获到 ${fmtValue(rt)}：参数与调用点不匹配，记录可能绑错了调用点` };
  }
  return { ok: true };
}
const traverse$2 = typeof _traverse === "function" ? _traverse : _traverse.default;
const MAX_ALIAS_DEPTH = 16;
const indexCache = /* @__PURE__ */ new WeakMap();
function programIndex(anyPath) {
  const program = anyPath.scope.getProgramParent().path;
  let idx = indexCache.get(program.node);
  if (idx) return idx;
  const built = { evals: [], functionDecls: /* @__PURE__ */ new Map(), builtinPatches: [] };
  const patch = (chain) => {
    if (touchesBuiltin(chain) && built.builtinPatches.length < 20) built.builtinPatches.push(chain.join("."));
  };
  program.traverse({
    // 可选调用 eval?.() 是间接 eval，只在全局作用域执行，归入已知局限
    CallExpression(p) {
      if (libExports$1.isIdentifier(p.node.callee, { name: "eval" })) built.evals.push(p);
      const callee = globalChain(p.node.callee, p.scope);
      if (callee && DEFINE_CALLS.has(callee.join(".")) && p.node.arguments[0]) {
        const target = globalChain(p.node.arguments[0], p.scope);
        patch(target);
        if (target && target.length === 1 && GLOBAL_ROOTS.has(target[0]) && built.builtinPatches.length < 20) built.builtinPatches.push(callee.join(".") + "(" + target[0] + ", …)");
      }
    },
    // Reflect.set?.(window, "Array", …)、Object.defineProperty?.(…)：可选调用同样检查
    OptionalCallExpression(p) {
      const callee = globalChain(p.node.callee, p.scope);
      if (!callee || !DEFINE_CALLS.has(callee.join(".")) || !p.node.arguments[0]) return;
      const target = globalChain(p.node.arguments[0], p.scope);
      patch(target);
      if (target && target.length === 1 && GLOBAL_ROOTS.has(target[0]) && built.builtinPatches.length < 20) built.builtinPatches.push(callee.join(".") + "?.(" + target[0] + ", …)");
    },
    AssignmentExpression(p) {
      const left = p.node.left;
      if (libExports$1.isMemberExpression(left)) patch(globalChain(left, p.scope));
      else if (libExports$1.isIdentifier(left)) patch(globalChain(left, p.scope));
    },
    UpdateExpression(p) {
      if (libExports$1.isMemberExpression(p.node.argument)) patch(globalChain(p.node.argument, p.scope));
    },
    UnaryExpression(p) {
      if (p.node.operator === "delete" && libExports$1.isMemberExpression(p.node.argument)) patch(globalChain(p.node.argument, p.scope));
    },
    // K 行第四轮：内置对象被当作值使用（`const A = Array`、`const d = Object.defineProperty`、作为实参传出），之后就能借别名改写，
    // 静态检查追不到。只放行不会把它交出去的用法：方法调用、直接调用、new、typeof、instanceof/in 的右侧、作为计算属性的键。
    Identifier(p) {
      const name = p.node.name;
      if (!(BUILTIN_ROOTS.has(name) || GLOBAL_ROOTS.has(name)) || !p.isReferencedIdentifier() || p.scope.getBinding(name)) return;
      valueUse(p);
    },
    ThisExpression(p) {
      if (thisIsGlobal(p.scope)) valueUse(p);
    },
    // g.Array、this.Object（g 可能是全局对象的别名）：以属性名触发同样的值使用检查（K 行第六轮）
    OptionalMemberExpression(p) {
      const pr = p.node.property;
      const name = !p.node.computed && libExports$1.isIdentifier(pr) ? pr.name : libExports$1.isStringLiteral(pr) ? pr.value : null;
      if (name && BUILTIN_ROOTS.has(name)) valueUse(p);
    },
    MemberExpression(p) {
      const pr = p.node.property;
      const name = !p.node.computed && libExports$1.isIdentifier(pr) ? pr.name : libExports$1.isStringLiteral(pr) ? pr.value : null;
      if (name && BUILTIN_ROOTS.has(name)) valueUse(p);
    },
    FunctionDeclaration(p) {
      const name = p.node.id?.name;
      if (!name) return;
      const list = built.functionDecls.get(name) ?? [];
      list.push(p);
      built.functionDecls.set(name, list);
    }
  });
  function valueUse(p) {
    {
      let top = p;
      for (; ; ) {
        const par = top.parentPath;
        if ((par?.isMemberExpression() || par?.isOptionalMemberExpression()) && par.node.object === top.node) top = par;
        else if (par?.isSequenceExpression() && par.node.expressions[par.node.expressions.length - 1] === top.node && par.parentPath?.isMemberExpression() && par.parentPath.node.object === par.node) top = par;
        else break;
      }
      const chain = globalChain(top.node, p.scope);
      if (!touchesBuiltin(chain)) return;
      const rest = GLOBAL_ROOTS.has(chain[0]) ? chain.slice(1) : chain;
      for (let k = 2; k < rest.length; k++) {
        if (DEFINE_CALLS.has(rest.slice(0, k).join("."))) {
          if (built.builtinPatches.length < 20) built.builtinPatches.push(chain.join(".") + "（改写函数被间接调用）");
          return;
        }
      }
      const dangerous = rest.length === 1 || rest[rest.length - 1] === "prototype" || DEFINE_CALLS.has(rest.join(".")) || rest.includes("[computed]");
      if (!dangerous) return;
      const parent = top.parentPath;
      const n = parent.node;
      if ((libExports$1.isCallExpression(n) || libExports$1.isNewExpression(n)) && n.callee === top.node) return;
      if (libExports$1.isUnaryExpression(n, { operator: "typeof" })) return;
      if (libExports$1.isBinaryExpression(n) && (n.operator === "instanceof" || n.operator === "in") && n.right === top.node) return;
      if (libExports$1.isMemberExpression(n) && n.computed && n.property === top.node) return;
      if (libExports$1.isAssignmentExpression(n) && n.left === top.node) return;
      if (libExports$1.isUpdateExpression(n) || libExports$1.isUnaryExpression(n, { operator: "delete" })) return;
      if (built.builtinPatches.length < 20) built.builtinPatches.push(chain.join(".") + "（被当作值使用）");
    }
  }
  for (const e of built.evals) {
    const arg = e.node.arguments[0];
    const src = libExports$1.isStringLiteral(arg) ? arg.value : libExports$1.isTemplateLiteral(arg) && arg.expressions.length === 0 ? arg.quasis[0]?.value.cooked ?? "" : null;
    if (src === null) continue;
    try {
      let hit = null;
      traverse$2(libExports$2.parse(src, { sourceType: "script" }), {
        Identifier(q) {
          if (!hit && (BUILTIN_ROOTS.has(q.node.name) || GLOBAL_ROOTS.has(q.node.name)) && q.isReferencedIdentifier()) {
            hit = q.node.name;
            q.stop();
          }
        }
      });
      if (hit && built.builtinPatches.length < 20) built.builtinPatches.push(`字面量 eval 里引用了 ${hit}`);
    } catch {
    }
  }
  indexCache.set(program.node, built);
  return built;
}
function isWithin(p, ancestor) {
  return p.node === ancestor.node || !!p.findParent((q) => q.node === ancestor.node);
}
function varScopeOf(scope) {
  return scope.getFunctionParent() ?? scope.getProgramParent();
}
const evalWritesCache = /* @__PURE__ */ new WeakMap();
function evalWrites(e) {
  if (evalWritesCache.has(e.node)) return evalWritesCache.get(e.node);
  const result = computeEvalWrites(e.node);
  evalWritesCache.set(e.node, result);
  return result;
}
function computeEvalWrites(call) {
  if (call.arguments.length === 0) return /* @__PURE__ */ new Set();
  const arg = call.arguments[0];
  let source = null;
  if (libExports$1.isStringLiteral(arg)) source = arg.value;
  else if (libExports$1.isTemplateLiteral(arg) && arg.expressions.length === 0) source = arg.quasis[0]?.value.cooked ?? null;
  else if (libExports$1.isNumericLiteral(arg) || libExports$1.isBooleanLiteral(arg) || libExports$1.isNullLiteral(arg)) return /* @__PURE__ */ new Set();
  if (source === null) return null;
  let ast;
  try {
    ast = libExports$2.parse(source, { sourceType: "script" });
  } catch {
    return null;
  }
  const names = /* @__PURE__ */ new Set();
  let unknown = false;
  const addTargets = (node) => {
    for (const id of Object.keys(libExports$1.getBindingIdentifiers(node))) names.add(id);
  };
  const addLoopTarget = (left) => {
    if (!libExports$1.isVariableDeclaration(left) && !libExports$1.isMemberExpression(left)) addTargets(left);
  };
  traverse$2(ast, {
    WithStatement() {
      unknown = true;
    },
    Identifier(p) {
      if (p.node.name === "eval" || p.node.name === "arguments") unknown = true;
    },
    AssignmentExpression(p) {
      if (!libExports$1.isMemberExpression(p.node.left)) addTargets(p.node.left);
    },
    UpdateExpression(p) {
      if (libExports$1.isIdentifier(p.node.argument)) names.add(p.node.argument.name);
    },
    VariableDeclarator(p) {
      addTargets(p.node.id);
    },
    FunctionDeclaration(p) {
      if (p.node.id) names.add(p.node.id.name);
    },
    ClassDeclaration(p) {
      if (p.node.id) names.add(p.node.id.name);
    },
    ForInStatement(p) {
      addLoopTarget(p.node.left);
    },
    ForOfStatement(p) {
      addLoopTarget(p.node.left);
    },
    CatchClause(p) {
      if (p.node.param) addTargets(p.node.param);
    }
  });
  return unknown ? null : names;
}
function dynamicScopeProblem(ref, binding, name, reassignCode) {
  if (ref.findParent((p) => p.isWithStatement())) {
    return { code: "callee-dynamic-scope", message: `${name} 位于 with 语句内，运行时可能解析到对象的同名属性，无法确认它指向被捕获的函数` };
  }
  const idx = programIndex(ref);
  const scopeRoot = binding.scope.path;
  const global = scopeRoot.isProgram();
  for (const e of idx.evals) {
    if (!global && !isWithin(e, scopeRoot)) continue;
    const writes = evalWrites(e);
    if (writes && !writes.has(name)) continue;
    if (!writes && global) {
      const v = e.getFunctionParent();
      if (!v || !isWithin(ref, v)) continue;
    }
    const at = e.node.loc ? `第 ${e.node.loc.start.line} 行的 ` : "";
    return {
      code: "callee-dynamic-scope",
      message: writes ? `${at}eval 代码会声明或改写 ${name}，运行时指向的函数可能变化` : `${at}eval 的代码无法静态读取（不是字面量字符串，或含有 eval、with、arguments），可能改写或遮蔽 ${name}`
    };
  }
  const own = varScopeOf(binding.scope);
  for (const fd of idx.functionDecls.get(name) ?? []) {
    if (fd.node === binding.path.node) continue;
    if (varScopeOf(fd.parentPath.scope) !== own) continue;
    const at = fd.node.loc ? `第 ${fd.node.loc.start.line} 行` : "同一作用域";
    return { code: reassignCode, message: `${at}还有同名的函数声明 ${name}（宽松模式下块内函数声明执行时会给外层同名变量赋值），运行时指向的函数可能变化` };
  }
  return null;
}
function wrapperPrefixProblem(outer, fn, reserved) {
  const body = outer.get("body").get("body");
  for (const stmt of body.slice(0, -1)) {
    if (!stmt.isVariableDeclaration()) return `委托之前有 ${stmt.node.type} 语句；替换后这些语句不再执行，也可能提前返回`;
    for (const decl of stmt.get("declarations")) {
      const id = decl.node.id;
      if (!libExports$1.isIdentifier(id)) return "委托之前的变量声明使用了解构";
      if (reserved.has(id.name)) return `委托之前重新声明了 ${id.name}`;
      const init = decl.get("init");
      const node = init.node;
      if (!node) continue;
      if (libExports$1.isStringLiteral(node) || libExports$1.isNumericLiteral(node) || libExports$1.isBooleanLiteral(node) || libExports$1.isNullLiteral(node)) continue;
      if (!libExports$1.isCallExpression(node) || !libExports$1.isIdentifier(node.callee)) return `委托之前 ${id.name} 的初值不是字面量，也不是对脚本函数的直接调用`;
      const helperName = node.callee.name;
      if (!node.arguments.every((a) => libExports$1.isStringLiteral(a) || libExports$1.isNumericLiteral(a) || libExports$1.isBooleanLiteral(a) || libExports$1.isNullLiteral(a))) return `委托之前对 ${helperName} 的调用参数不全是字面量`;
      const hb = init.scope.getBinding(helperName);
      const hp = functionOfBinding(hb);
      if (!hb || !hp || hp.node === outer.node || hp.node === fn.node) return `委托之前调用的 ${helperName} 无法解析为另一个函数声明`;
      if (reassignedOutside(hb, hp)) return `委托之前调用的 ${helperName} 在函数外被重新赋值`;
      const dyn = dynamicScopeProblem(init.get("callee"), hb, helperName, "binding-reassigned");
      if (dyn) return `委托之前调用的 ${helperName}：${dyn.message}`;
      if (hp.node.async || hp.node.generator) return `委托之前调用的 ${helperName} 是 async 或生成器函数`;
      const impure = pureHelperProblem(hp, hb, helperName);
      if (impure) return `委托之前调用的 ${helperName} ${impure}`;
    }
  }
  return null;
}
const isPlainLiteral = (n) => libExports$1.isStringLiteral(n) || libExports$1.isNumericLiteral(n) || libExports$1.isBooleanLiteral(n) || libExports$1.isNullLiteral(n);
function provablyArray(n) {
  if (libExports$1.isArrayExpression(n)) return true;
  if (!libExports$1.isCallExpression(n)) return false;
  const c = n.callee;
  if (libExports$1.isMemberExpression(c)) return !c.computed && libExports$1.isIdentifier(c.property, { name: "concat" }) && libExports$1.isArrayExpression(c.object) && n.arguments.every((a) => provablyArray(a));
  if (!libExports$1.isFunctionExpression(c) || n.arguments.length > 0) return false;
  const body = c.body.body;
  if (body.length === 0 || !libExports$1.isReturnStatement(body[body.length - 1])) return false;
  let ok = true;
  const visit = (node) => {
    if (!ok) return;
    if (libExports$1.isFunction(node)) return;
    if (libExports$1.isReturnStatement(node) && !provablyArray(node.argument)) {
      ok = false;
      return;
    }
    for (const key of libExports$1.VISITOR_KEYS[node.type] ?? []) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach((x) => x && visit(x));
      else if (v && typeof v.type === "string") visit(v);
    }
  };
  body.forEach(visit);
  return ok;
}
const BUILTIN_ROOTS = /* @__PURE__ */ new Set(["Array", "Object", "Symbol", "Function", "Reflect"]);
const GLOBAL_ROOTS = /* @__PURE__ */ new Set(["window", "globalThis", "self", "this", "top", "parent", "frames"]);
const DEFINE_CALLS = /* @__PURE__ */ new Set(["Object.defineProperty", "Object.defineProperties", "Object.setPrototypeOf", "Object.assign", "Reflect.defineProperty", "Reflect.set", "Reflect.setPrototypeOf"]);
function thisIsGlobal(scope) {
  for (let s = scope; s; s = s.parent) {
    if (s.path.isFunction() && !s.path.isArrowFunctionExpression()) return false;
  }
  return true;
}
function globalChain(n, scope) {
  const chain = [];
  let cur = n;
  for (; ; ) {
    if (libExports$1.isMemberExpression(cur) || libExports$1.isOptionalMemberExpression(cur)) {
      chain.unshift(!cur.computed && libExports$1.isIdentifier(cur.property) ? cur.property.name : libExports$1.isStringLiteral(cur.property) ? cur.property.value : "[computed]");
      cur = cur.object;
    } else if (libExports$1.isSequenceExpression(cur)) {
      cur = cur.expressions[cur.expressions.length - 1];
    } else break;
  }
  if (libExports$1.isThisExpression(cur) && thisIsGlobal(scope)) chain.unshift("this");
  else if (libExports$1.isIdentifier(cur) && !scope.getBinding(cur.name)) chain.unshift(cur.name);
  else {
    const i = chain.findIndex((seg) => BUILTIN_ROOTS.has(seg));
    return i >= 0 ? chain.slice(i) : null;
  }
  while (chain.length > 1 && GLOBAL_ROOTS.has(chain[0]) && GLOBAL_ROOTS.has(chain[1])) chain.shift();
  return chain;
}
const touchesBuiltin = (chain) => !!chain && (BUILTIN_ROOTS.has(chain[0]) || GLOBAL_ROOTS.has(chain[0]) && BUILTIN_ROOTS.has(chain[1] ?? ""));
function pureHelperProblem(hp, hb, name) {
  if (!hp.node.params.every((p) => libExports$1.isIdentifier(p))) return "的形参不全是普通标识符";
  const body = hp.get("body");
  if (!body.isBlockStatement()) return "不是块语句函数体";
  const top = body.get("body");
  const last = top[top.length - 1];
  const isSelfAssign = (n) => libExports$1.isAssignmentExpression(n, { operator: "=" }) && libExports$1.isIdentifier(n.left, { name }) && libExports$1.isFunctionExpression(n.right);
  const selfAssignNodes = /* @__PURE__ */ new Set();
  top.forEach((st, i) => {
    if (i < top.length - 1 && st.isExpressionStatement() && isSelfAssign(st.node.expression)) selfAssignNodes.add(st.node.expression);
  });
  const lastArg = last?.isReturnStatement() ? last.node.argument : null;
  if (libExports$1.isSequenceExpression(lastArg) && isSelfAssign(lastArg.expressions[0])) selfAssignNodes.add(lastArg.expressions[0]);
  const selfCall = libExports$1.isSequenceExpression(lastArg) ? lastArg.expressions[lastArg.expressions.length - 1] : lastArg;
  const selfCallOk = selfAssignNodes.size === 1 && libExports$1.isCallExpression(selfCall) && libExports$1.isIdentifier(selfCall.callee, { name }) && selfCall.arguments.every(isPlainLiteral);
  if (hb.constantViolations.some((v) => !selfAssignNodes.has(v.node))) return `除了一次自替换之外还有对 ${name} 的赋值`;
  let problem = null;
  const fail = (p, why) => {
    if (!problem) problem = `${why}（第 ${p.node.loc?.start.line ?? "?"} 行），不能确认它没有可观察的作用`;
    p.stop();
  };
  const declaredInside = (b) => !!b && isWithin(b.scope.path, hp);
  body.traverse({
    enter(p) {
      const n = p.node;
      if (libExports$1.isBlockStatement(n) || libExports$1.isEmptyStatement(n) || libExports$1.isReturnStatement(n) || isPlainLiteral(n) || libExports$1.isSequenceExpression(n)) return;
      if (libExports$1.isVariableDeclaration(n)) return;
      if (libExports$1.isVariableDeclarator(n)) {
        if (!libExports$1.isIdentifier(n.id)) fail(p, "使用了解构声明");
        return;
      }
      if (libExports$1.isExpressionStatement(n)) {
        if (!isSelfAssign(n.expression) && !libExports$1.isAssignmentExpression(n.expression)) fail(p, "有单独执行的表达式语句");
        return;
      }
      if (libExports$1.isArrayExpression(n)) {
        if (n.elements.some((e) => !e || libExports$1.isSpreadElement(e))) fail(p, "数组含空位或展开语法");
        return;
      }
      if (libExports$1.isFunctionExpression(n)) {
        if (n.async || n.generator || !n.params.every((x) => libExports$1.isIdentifier(x))) fail(p, "定义了 async、生成器或非简单形参的函数");
        return;
      }
      if (libExports$1.isIdentifier(n)) {
        if (!p.isReferencedIdentifier()) return;
        if (n.name === "arguments" || n.name === "eval") {
          fail(p, `读取了 ${n.name}`);
          return;
        }
        if (!p.scope.getBinding(n.name)) fail(p, `读取了未声明的全局名字 ${n.name}`);
        return;
      }
      if (libExports$1.isAssignmentExpression(n)) {
        if (selfAssignNodes.has(n)) return;
        if (n.operator !== "=" || !libExports$1.isIdentifier(n.left) || !declaredInside(p.scope.getBinding(n.left.name))) fail(p, "给函数外部的变量、属性赋值，或使用了复合赋值");
        return;
      }
      if (libExports$1.isMemberExpression(n)) {
        const parent = p.parent;
        if (n.computed || !libExports$1.isIdentifier(n.property, { name: "concat" }) || !libExports$1.isArrayExpression(n.object) || !libExports$1.isCallExpression(parent) || parent.callee !== n) fail(p, "访问了属性（可能触发 getter），只允许数组字面量的 .concat");
        return;
      }
      if (libExports$1.isCallExpression(n)) {
        const callee = n.callee;
        if (libExports$1.isFunctionExpression(callee)) {
          if (!n.arguments.every(isPlainLiteral)) fail(p, "立即调用的函数参数不全是字面量");
          return;
        }
        if (libExports$1.isMemberExpression(callee)) {
          if (!n.arguments.every((a) => provablyArray(a))) {
            fail(p, "concat 的参数不能证明是数组（对象参数的 Symbol.isConcatSpreadable getter 会被执行）");
            return;
          }
          const patches = programIndex(p).builtinPatches;
          if (patches.length > 0) {
            fail(p, `脚本里改写了内置对象（${patches[0]}），不能确认 concat 没有被替换`);
            return;
          }
          return;
        }
        if (libExports$1.isIdentifier(callee, { name }) && n === selfCall && selfCallOk && p.scope.getBinding(name) === hb) return;
        fail(p, "调用了其他函数或方法");
        return;
      }
      fail(p, `含有 ${n.type}`);
    }
  });
  return problem;
}
function checkWrapper(root, fn) {
  const outer = root.path;
  if (!outer.isFunctionDeclaration() || !outer.node.id) return { ok: false, shape: false };
  const name = outer.node.id.name;
  const assign = fn.parentPath;
  if (!assign || !assign.isAssignmentExpression({ operator: "=" })) return { ok: false, shape: false };
  const left = assign.node.left;
  if (!libExports$1.isIdentifier(left, { name }) || assign.scope.getBinding(name) !== root) return { ok: false, shape: false };
  if (!assign.findParent((p) => p.node === outer.node)) return { ok: false, shape: false };
  const bad = (reason) => ({ ok: false, shape: true, reason });
  if (root.constantViolations.length !== 1 || root.constantViolations[0].node !== assign.node) return bad(`${name} 除了 ${name} = function… 之外还有别的赋值或重复声明`);
  if (outer.node.async || outer.node.generator || fn.node.async || fn.node.generator) return bad(`${name} 或被捕获的函数是 async 或生成器函数，调用的值不是解码结果`);
  const body = outer.node.body.body;
  const last = body[body.length - 1];
  if (!libExports$1.isReturnStatement(last) || !libExports$1.isSequenceExpression(last.argument)) return bad(`${name} 的最后一条语句不是 return ${name} = function…, ${name}(…)`);
  const seq = last.argument.expressions;
  if (seq.length !== 2 || seq[0] !== assign.node) return bad(`${name} 的最后一条 return 不是 ${name} = function…, ${name}(…) 两段`);
  const call = seq[1];
  if (!libExports$1.isCallExpression(call) || !libExports$1.isIdentifier(call.callee, { name })) return bad(`${name} 的最后一条 return 没有调用 ${name}`);
  const params = outer.node.params;
  if (!params.every((p) => libExports$1.isIdentifier(p))) return bad(`${name} 的形参不全是普通标识符`);
  if (call.arguments.length !== params.length) return bad(`${name} 委托时传入的参数个数与形参不同`);
  const reserved = /* @__PURE__ */ new Set([name, "arguments"]);
  for (let i = 0; i < params.length; i++) {
    const a = call.arguments[i];
    const pname = params[i].name;
    reserved.add(pname);
    if (!libExports$1.isIdentifier(a, { name: pname })) return bad(`${name} 委托时第 ${i + 1} 个参数不是形参 ${pname}`);
    const pb = outer.scope.getBinding(pname);
    if (!pb || pb.kind !== "param") return bad(`${name} 的形参 ${pname} 被重复声明`);
    if (pb.constantViolations.some((v) => !v.findParent((p) => p.node === fn.node))) return bad(`${name} 的形参 ${pname} 在委托之前可能被改写`);
  }
  let readsArguments = false;
  outer.get("body").traverse({
    Function(p) {
      if (!p.isArrowFunctionExpression()) p.skip();
    },
    Identifier(p) {
      if (p.node.name === "arguments") {
        readsArguments = true;
        p.stop();
      }
    }
  });
  if (readsArguments) return bad(`${name} 在委托之前读取了 arguments，可能借它改写形参`);
  const idx = programIndex(outer);
  if (idx.evals.some((e) => isWithin(e, outer))) return bad(`${name} 内有 eval，可能改写形参或 ${name} 本身`);
  const prefix = wrapperPrefixProblem(outer, fn, reserved);
  if (prefix) return bad(prefix);
  return { ok: true };
}
function isSelfReplacingWrapper(root, fn) {
  return checkWrapper(root, fn).ok;
}
function isSelfReplacementOf(root, fn) {
  const outer = root.path;
  if (!outer.isFunctionDeclaration() || !outer.node.id) return false;
  const name = outer.node.id.name;
  const assign = fn.parentPath;
  if (!assign || !assign.isAssignmentExpression({ operator: "=" }) || !libExports$1.isIdentifier(assign.node.left, { name }) || assign.scope.getBinding(name) !== root) return false;
  if (!assign.findParent((p) => p.node === outer.node)) return false;
  return root.constantViolations.length === 1 && root.constantViolations[0].node === assign.node;
}
const rootMatchCache = /* @__PURE__ */ new WeakMap();
function rootMatches(root, fn) {
  let m = rootMatchCache.get(root);
  if (!m) {
    m = /* @__PURE__ */ new WeakMap();
    rootMatchCache.set(root, m);
  }
  if (m.has(fn.node)) return m.get(fn.node);
  const r = rootMatchesUncached(root, fn);
  m.set(fn.node, r);
  return r;
}
function rootMatchesUncached(root, fn) {
  const target = functionOfBinding(root);
  if (target && target.node === fn.node) return reassignedOutside(root, target) ? null : "direct";
  const w = checkWrapper(root, fn);
  if (w.ok) return "self-replacing";
  if (w.shape) return { code: "callee-wrapper-unsafe", message: `自替换包装不成立：${w.reason}` };
  return null;
}
function resolveCalleeIdentity(callPath, fn) {
  const callee = callPath.node.callee;
  if (!libExports$1.isIdentifier(callee)) return { ok: false, code: "callee-not-identifier", message: `被调用者是 ${callee.type}，不是普通标识符，不进入替换候选` };
  if (fn.node.async || fn.node.generator) return { ok: false, code: "callee-async-or-generator", message: "被捕获的函数是 async 或生成器函数，调用的值是 Promise 或迭代器，不是记录到的返回值" };
  const first = callPath.scope.getBinding(callee.name);
  if (!first) return { ok: false, code: "callee-binding-unresolved", message: `${callee.name} 在该调用点的作用域里无法解析` };
  let binding = first;
  let ref = callPath.get("callee");
  const chain = [callee.name];
  const seen2 = /* @__PURE__ */ new Set();
  for (let depth = 0; depth <= MAX_ALIAS_DEPTH; depth++) {
    const name = chain[chain.length - 1];
    const direct = functionOfBinding(binding);
    const isRoot = !!direct && direct.node === fn.node;
    const dyn = dynamicScopeProblem(ref, binding, name, isRoot || binding.path.isFunctionDeclaration() ? "binding-reassigned" : "callee-alias-reassigned");
    if (dyn) return { ok: false, ...dyn };
    if (isRoot && reassignedOutside(binding, direct)) {
      return { ok: false, code: "binding-reassigned", message: `${name} 在函数外部被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const m = rootMatches(binding, fn);
    if (m && typeof m === "object") return { ok: false, ...m };
    if (m) {
      const via = chain.length === 1 ? m : m === "direct" ? "alias" : "alias+self-replacing";
      return { ok: true, via, chain };
    }
    if (seen2.has(binding)) return { ok: false, code: "callee-alias-cycle", message: `别名链 ${chain.join(" → ")} 出现循环` };
    seen2.add(binding);
    const p = binding.path;
    if (p.isVariableDeclarator() && binding.scope.path.isProgram()) {
      const kind = p.parentPath?.node?.kind ?? "var";
      const isModule = binding.scope.path.node.sourceType === "module";
      if (!isModule && kind !== "const") {
        return { ok: false, code: "callee-alias-global", message: `别名 ${name} 用 ${kind} 声明在经典脚本的全局作用域：其他脚本可以改写它（var 是 window 属性，let 是各脚本共享的全局绑定），无法确认它指向被捕获的函数` };
      }
    }
    if (!p.isVariableDeclarator() || !libExports$1.isIdentifier(p.node.init)) {
      return {
        ok: false,
        code: functionOfBinding(binding) ? "callee-binding-mismatch" : "callee-binding-unresolved",
        message: chain.length === 1 ? `${name} 不是被捕获函数的绑定，也不是 var ${name} = <标识符> 形式的别名，无法确认它指向被捕获的函数` : `别名链 ${chain.join(" → ")} 的末端 ${name} 既不是被捕获的函数，也不是可证明的自替换包装`
      };
    }
    if (binding.constantViolations.length > 0) {
      return { ok: false, code: "callee-alias-reassigned", message: `别名 ${name} 被重新赋值或重复声明，运行时指向的函数可能变化` };
    }
    const next = p.node.init.name;
    const nb = p.scope.getBinding(next);
    if (!nb) return { ok: false, code: "callee-binding-unresolved", message: `别名链 ${chain.join(" → ")} → ${next}：${next} 无法解析` };
    chain.push(next);
    ref = p.get("init");
    binding = nb;
  }
  return { ok: false, code: "callee-alias-too-deep", message: `别名链超过 ${MAX_ALIAS_DEPTH} 层：${chain.slice(0, 5).join(" → ")} …` };
}
const MAX_WRAPPER_DEPTH = 8;
const BINARY_OPS = /* @__PURE__ */ new Set(["+", "-", "*", "/", "%", "|", "&", "^", "<<", ">>", ">>>"]);
const NOT_STATIC = Symbol("not-static");
function evalWrapperExpr(n, params) {
  if (libExports$1.isNumericLiteral(n) || libExports$1.isStringLiteral(n) || libExports$1.isBooleanLiteral(n)) return n.value;
  if (libExports$1.isNullLiteral(n)) return null;
  if (libExports$1.isIdentifier(n)) return params.has(n.name) ? params.get(n.name) : NOT_STATIC;
  if (libExports$1.isUnaryExpression(n) && (n.operator === "-" || n.operator === "+" || n.operator === "~" || n.operator === "!")) {
    const v = evalWrapperExpr(n.argument, params);
    if (v === NOT_STATIC) return NOT_STATIC;
    const x = v;
    return n.operator === "-" ? -x : n.operator === "+" ? +x : n.operator === "~" ? ~x : !x;
  }
  if (libExports$1.isBinaryExpression(n) && BINARY_OPS.has(n.operator) && !libExports$1.isPrivateName(n.left)) {
    const a = evalWrapperExpr(n.left, params);
    const b = evalWrapperExpr(n.right, params);
    if (a === NOT_STATIC || b === NOT_STATIC) return NOT_STATIC;
    switch (n.operator) {
      case "+":
        return a + b;
      case "-":
        return a - b;
      case "*":
        return a * b;
      case "/":
        return a / b;
      case "%":
        return a % b;
      case "|":
        return a | b;
      case "&":
        return a & b;
      case "^":
        return a ^ b;
      case "<<":
        return a << b;
      case ">>":
        return a >> b;
      case ">>>":
        return a >>> b;
    }
  }
  return NOT_STATIC;
}
function literalArg(n) {
  return evalWrapperExpr(n, /* @__PURE__ */ new Map());
}
function wrapperInnerCall(fnPath) {
  const f = fnPath.node;
  if (f.async || f.generator || !f.params.every((p) => libExports$1.isIdentifier(p))) return null;
  if (!libExports$1.isBlockStatement(f.body) || f.body.body.length !== 1) return null;
  const ret = f.body.body[0];
  if (!libExports$1.isReturnStatement(ret) || !libExports$1.isCallExpression(ret.argument) || !libExports$1.isIdentifier(ret.argument.callee)) return null;
  const names = new Set(f.params.map((p) => p.name));
  for (const name of names) {
    const b = fnPath.scope.getBinding(name);
    if (!b || b.kind !== "param" || b.constantViolations.length > 0) return null;
  }
  const okArg = (a) => {
    if (libExports$1.isNumericLiteral(a) || libExports$1.isStringLiteral(a) || libExports$1.isBooleanLiteral(a) || libExports$1.isNullLiteral(a)) return true;
    if (libExports$1.isIdentifier(a)) return names.has(a.name);
    if (libExports$1.isUnaryExpression(a)) return ["-", "+", "~", "!"].includes(a.operator) && okArg(a.argument);
    if (libExports$1.isBinaryExpression(a)) return BINARY_OPS.has(a.operator) && !libExports$1.isPrivateName(a.left) && okArg(a.left) && okArg(a.right);
    return false;
  };
  if (!ret.argument.arguments.every((a) => okArg(a))) return null;
  let usesParam = false;
  for (const a of ret.argument.arguments) libExports$1.traverseFast(a, (n) => {
    if (libExports$1.isIdentifier(n) && names.has(n.name)) usesParam = true;
  });
  if (!usesParam) return null;
  return fnPath.get("body.body.0.argument");
}
function wrapperFunctionOf(callPath) {
  const callee = callPath.node.callee;
  if (!libExports$1.isIdentifier(callee)) return null;
  const b = callPath.scope.getBinding(callee.name);
  if (!b || b.constantViolations.length > 0) return null;
  let fn = null;
  if (b.path.isFunctionDeclaration()) fn = b.path;
  else if (b.path.isVariableDeclarator() && libExports$1.isFunctionExpression(b.path.node.init)) fn = b.path.get("init");
  if (!fn || !fn.isFunction()) return null;
  return { fn, name: callee.name, binding: b };
}
function resolveWrappedCall(callPath, fn) {
  let call = callPath;
  const first = callArgValues(call);
  if (!first) return { ok: false, code: "wrapper-dynamic-arguments", message: "包装函数的调用实参不全是字面量（或只读常量对象的属性）" };
  let values = first;
  const chain = [];
  for (let depth = 0; depth < MAX_WRAPPER_DEPTH; depth++) {
    const w = wrapperFunctionOf(call);
    if (!w) return { ok: false, code: "wrapper-not-function", message: "被调用者不是可证明的包装函数（函数声明或未改写的函数表达式变量）" };
    const dyn = dynamicScopeProblem(call.get("callee"), w.binding, w.name, "callee-alias-reassigned");
    if (dyn) return { ok: false, ...dyn };
    if (w.fn.node === fn.node) return { ok: false, code: "wrapper-is-root", message: "被调用者就是解码函数本身" };
    const inner = wrapperInnerCall(w.fn);
    if (!inner) return { ok: false, code: "wrapper-shape", message: `${w.name} 的函数体不是只有一句 return F(参数的算术运算)` };
    chain.push(w.name);
    const params = /* @__PURE__ */ new Map();
    w.fn.node.params.forEach((p, i) => params.set(p.name, values[i]));
    const next = [];
    for (const a of inner.node.arguments) {
      const v = evalWrapperExpr(a, params);
      if (v === NOT_STATIC) return { ok: false, code: "wrapper-shape", message: `${w.name} 的内层实参不能按字面量求值` };
      next.push(v);
    }
    values = next;
    const id = resolveCalleeIdentity(inner, fn);
    if (id.ok) return { ok: true, args: values, chain: [...chain, ...id.chain], root: id };
    call = inner;
  }
  return { ok: false, code: "wrapper-too-deep", message: `包装函数超过 ${MAX_WRAPPER_DEPTH} 层` };
}
function wrapperInnerCallOf(fnPath) {
  return wrapperInnerCall(fnPath);
}
const constObjectCache = /* @__PURE__ */ new WeakMap();
function constObjectOf(b) {
  if (constObjectCache.has(b)) return constObjectCache.get(b);
  const result = (() => {
    if (!b.path.isVariableDeclarator() || !libExports$1.isObjectExpression(b.path.node.init) || b.constantViolations.length > 0) return null;
    const map = /* @__PURE__ */ new Map();
    for (const p of b.path.node.init.properties) {
      if (!libExports$1.isObjectProperty(p) || p.computed) return null;
      const k = libExports$1.isIdentifier(p.key) ? p.key.name : libExports$1.isStringLiteral(p.key) ? p.key.value : null;
      if (k === null || k === "__proto__" || map.has(k)) return null;
      const v = literalArg(p.value);
      if (v === NOT_STATIC) return null;
      map.set(k, v);
    }
    for (const r of b.referencePaths) {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return null;
      const key = !m.node.computed && libExports$1.isIdentifier(m.node.property) ? m.node.property.name : m.node.computed && libExports$1.isStringLiteral(m.node.property) ? m.node.property.value : null;
      if (key === null) return null;
      const mp = m.parentPath;
      if (mp?.isAssignmentExpression() && mp.node.left === m.node) return null;
      if (mp?.isUpdateExpression() || mp?.isUnaryExpression({ operator: "delete" })) return null;
      if ((mp?.isCallExpression() || mp?.isNewExpression()) && mp.node.callee === m.node) return null;
      if (mp?.isForXStatement() && mp.node.left === m.node) return null;
    }
    return map;
  })();
  constObjectCache.set(b, result);
  return result;
}
function staticArg(argPath) {
  const n = argPath.node;
  const lit = literalArg(n);
  if (lit !== NOT_STATIC) return lit;
  if (!libExports$1.isMemberExpression(n) || !libExports$1.isIdentifier(n.object)) return NOT_STATIC;
  const key = !n.computed && libExports$1.isIdentifier(n.property) ? n.property.name : n.computed && libExports$1.isStringLiteral(n.property) ? n.property.value : null;
  if (key === null) return NOT_STATIC;
  const b = argPath.scope.getBinding(n.object.name);
  if (!b) return NOT_STATIC;
  const map = constObjectOf(b);
  if (!map || !map.has(key)) return NOT_STATIC;
  const decl = b.path.node;
  const sameFn = argPath.getFunctionParent()?.node === b.path.getFunctionParent()?.node;
  if (sameFn && (n.start == null || decl.end == null || n.start < decl.end)) return NOT_STATIC;
  return map.get(key);
}
function callArgValues(callPath) {
  const out = [];
  for (const a of callPath.get("arguments")) {
    if (a.isSpreadElement() || a.isArgumentPlaceholder()) return null;
    const v = staticArg(a);
    if (v === NOT_STATIC) return null;
    out.push(v);
  }
  return out;
}
function hasConstMemberArgs(callPath) {
  return callPath.node.arguments.some((a) => literalArg(a) === NOT_STATIC) && callArgValues(callPath) !== null;
}
const traverse$1 = typeof _traverse === "function" ? _traverse : _traverse.default;
const isLit = (n) => libExports$1.isStringLiteral(n) || libExports$1.isNumericLiteral(n) || libExports$1.isBooleanLiteral(n) || libExports$1.isNullLiteral(n);
const litKey = (n) => JSON.stringify([n.type, n.value ?? null]);
function wrapperRootOf(fn) {
  const assign = fn.parentPath;
  if (!assign?.isAssignmentExpression({ operator: "=" }) || !libExports$1.isIdentifier(assign.node.left)) return null;
  const root = assign.scope.getBinding(assign.node.left.name);
  return root && isSelfReplacingWrapper(root, fn) ? root : null;
}
function returnedLocal(fn) {
  const body = fn.node.body;
  if (!libExports$1.isBlockStatement(body)) return null;
  const last = body.body[body.body.length - 1];
  if (!libExports$1.isReturnStatement(last)) return null;
  const arg = libExports$1.isSequenceExpression(last.argument) ? last.argument.expressions[last.argument.expressions.length - 1] : last.argument;
  if (!libExports$1.isIdentifier(arg)) return null;
  const b = fn.scope.getBinding(arg.name);
  return b && b.scope === fn.scope ? b : null;
}
function proveCache(fn, root, cache) {
  const name = cache.identifier.name;
  const bad = (reason) => ({ ok: false, cache: name, reason });
  const outer = root.path;
  if (cache.scope !== outer.scope) return bad(`${name} 不是包装 ${root.identifier.name} 的形参或局部变量`);
  if (cache.kind !== "param" && !(cache.kind === "var" && cache.path.isVariableDeclarator() && !cache.path.node.init)) return bad(`${name} 不是形参或无初值的 var`);
  const lastStmt = outer.node.body.body[outer.node.body.body.length - 1];
  const delegation = lastStmt.argument.expressions[1];
  let keyBinding = null;
  const writes = [];
  const reads = [];
  const valueStores = [];
  const sameKey = (k, at) => {
    if (!libExports$1.isIdentifier(k)) return "缓存的键不是局部变量";
    const kb2 = at.scope.getBinding(k.name);
    if (!kb2 || kb2.scope !== fn.scope) return `缓存的键 ${k.name} 不是解码函数的局部变量`;
    if (keyBinding && keyBinding !== kb2) return "缓存的读写使用了不同的键";
    keyBinding = kb2;
    return null;
  };
  for (const ref of cache.referencePaths) {
    if (!isWithin(ref, fn)) {
      if (delegation.arguments.includes(ref.node)) continue;
      return bad(`${name} 在解码函数之外被读取（第 ${ref.node.loc?.start.line ?? "?"} 行）`);
    }
    if (ref.getFunctionParent()?.node !== fn.node) return bad(`${name} 在解码函数内嵌套的函数里被使用`);
    const member = ref.parentPath;
    if (!member?.isMemberExpression() || member.node.object !== ref.node || !member.node.computed) return bad(`${name} 不是以 ${name}[键] 的形式使用`);
    const why = sameKey(member.node.property, member);
    if (why) return bad(why);
    const use = member.parentPath;
    if (use.isAssignmentExpression({ operator: "=" }) && use.node.left === member.node) {
      if (!libExports$1.isIdentifier(use.node.right)) return bad("写入缓存的不是一个局部变量");
      const xb = use.scope.getBinding(use.node.right.name);
      if (!xb || xb.scope !== fn.scope) return bad("写入缓存的不是解码函数的局部变量");
      valueStores.push(xb);
      writes.push(use.node);
    } else if (use.isVariableDeclarator() && use.node.init === member.node && libExports$1.isIdentifier(use.node.id)) {
      const lb = use.scope.getBinding(use.node.id.name);
      if (!lb || lb.scope !== fn.scope || lb.constantViolations.length > 0) return bad("读出缓存的局部变量被改写");
      reads.push(lb);
    } else return bad(`${name}[键] 出现在缓存读写之外的位置`);
  }
  for (const v of cache.constantViolations) {
    if (!isWithin(v, fn) || v.getFunctionParent()?.node !== fn.node) return bad(`${name} 在解码函数之外被赋值`);
    const n = v.node;
    if (!libExports$1.isAssignmentExpression(n, { operator: "=" }) || !(libExports$1.isIdentifier(n.right, { name: "arguments" }) || libExports$1.isObjectExpression(n.right) && n.right.properties.length === 0 || libExports$1.isArrayExpression(n.right) && n.right.elements.length === 0)) {
      return bad(`${name} 的赋值不是新建缓存对象（arguments、{}、[]）`);
    }
    writes.push(n);
  }
  const initKinds = new Set(cache.constantViolations.map((v) => {
    const r = v.node.right;
    return libExports$1.isIdentifier(r, { name: "arguments" }) ? "arguments" : libExports$1.isArrayExpression(r) ? "array" : "object";
  }));
  const kb = keyBinding;
  if (!kb || writes.length === 0) return bad("没有找到缓存的读写");
  const initArgs = new Set(cache.constantViolations.map((v) => v.node.right));
  let stray = null;
  fn.traverse({
    Function(p) {
      if (!p.isArrowFunctionExpression()) p.skip();
    },
    Identifier(p) {
      if (!stray && p.node.name === "arguments" && p.isReferencedIdentifier() && !initArgs.has(p.node)) {
        stray = p.node;
        p.stop();
      }
    }
  });
  if (stray) return bad(`解码函数在第 ${stray.loc?.start.line ?? "?"} 行使用了 arguments（宽松模式下可改写键对应的形参）`);
  if (kb.constantViolations.length > 0 || !kb.path.isVariableDeclarator()) return bad("缓存的键被改写或不是 var 声明");
  const init = kb.path.node.init;
  let pId = null;
  let other = null;
  let integerKeyArgs = false;
  let eRecipe = null;
  let eNumbers = [];
  let eHasString = false;
  let eString = null;
  let eDigitStrings = [];
  const assumptions = [];
  if (libExports$1.isIdentifier(init)) pId = init;
  else if (libExports$1.isBinaryExpression(init, { operator: "+" })) {
    if (libExports$1.isIdentifier(init.left) && fn.scope.getBinding(init.left.name)?.kind === "param") {
      pId = init.left;
      other = init.right;
    } else if (libExports$1.isIdentifier(init.right) && fn.scope.getBinding(init.right.name)?.kind === "param") {
      pId = init.right;
      other = init.left;
    }
  }
  const pb = pId ? fn.scope.getBinding(pId.name) : void 0;
  if (!pId || !pb || pb.kind !== "param" || pb.scope !== fn.scope) return bad("缓存的键不是由解码函数的形参构成");
  const keySide = libExports$1.isIdentifier(init) || libExports$1.isBinaryExpression(init) && init.left === pId ? "P+E" : "E+P";
  if (other && !isLit(other)) {
    if (!libExports$1.isIdentifier(other)) return bad("缓存键里形参之外的部分不是字面量或局部变量");
    const eb = fn.scope.getBinding(other.name);
    const einit = eb?.path.isVariableDeclarator() ? eb.path.node.init : null;
    if (libExports$1.isMemberExpression(einit) && libExports$1.isIdentifier(einit.object) && libExports$1.isNumericLiteral(einit.property)) eRecipe = { kind: "array", arrayName: einit.object.name, index: einit.property.value };
    if (!eb || eb.scope !== fn.scope || eb.constantViolations.length > 0 || !libExports$1.isMemberExpression(einit) || !einit.computed || !libExports$1.isNumericLiteral(einit.property) || !libExports$1.isIdentifier(einit.object)) {
      return bad("缓存键里形参之外的部分不是 A[数字]");
    }
    const ab = fn.scope.getBinding(einit.object.name);
    if (!ab || ab.scope !== outer.scope || ab.constantViolations.length > 0) return bad("缓存键读取的数组不是包装的局部变量");
    const ro = arrayReadOnlyProblem(ab);
    if (ro) return bad(ro);
    const elements = helperArrayElements(ab, assumptions);
    if (!elements) return bad("无法确认缓存键读取的数组只含字符串字面量");
    const injective = elementsInjectiveProblem(elements, libExports$1.isIdentifier(init) || libExports$1.isBinaryExpression(init) && init.left === pId ? "P+E" : "E+P");
    if (injective) return bad(injective);
    integerKeyArgs = true;
    eNumbers = elements.values.filter((v) => typeof v === "number");
    eDigitStrings = elements.values.filter((v) => typeof v === "string" && /^[0-9]*$/.test(v));
  } else if (libExports$1.isNumericLiteral(other)) {
    eNumbers = [other.value];
    eRecipe = { kind: "literal", value: other.value };
  } else if (libExports$1.isStringLiteral(other)) {
    eHasString = true;
    eString = other.value;
    eRecipe = { kind: "literal", value: other.value };
  } else if (other) return bad("缓存键里形参之外的字面量不是数字或字符串（布尔值、null 与数字相加会改变键的含义）");
  const topLevel = fn.node.body.body;
  const keyStmt = kb.path.parentPath.node;
  const keyIndex = topLevel.indexOf(keyStmt);
  if (keyIndex < 0) return bad("缓存的键不在解码函数体顶层声明");
  let adjusted = false;
  let delta = 0;
  for (const v of pb.constantViolations) {
    const n = v.node;
    const st = v.parentPath?.node;
    const okShape = libExports$1.isAssignmentExpression(n, { operator: "=" }) && libExports$1.isBinaryExpression(n.right) && (n.right.operator === "-" || n.right.operator === "+") && libExports$1.isIdentifier(n.right.left, { name: pId.name }) && libExports$1.isNumericLiteral(n.right.right);
    const idx = topLevel.indexOf(st);
    if (!okShape || !libExports$1.isExpressionStatement(st) || idx < 0 || idx >= keyIndex || adjusted) return bad(`形参 ${pId.name} 在缓存键之外还被改写`);
    adjusted = true;
    const r = n.right;
    delta = (r.operator === "-" ? -1 : 1) * r.right.value;
  }
  const j = fn.node.params.findIndex((p) => libExports$1.isIdentifier(p, { name: pId.name }));
  const ret = returnedLocal(fn);
  if (!ret) return bad("解码函数末尾没有返回一个局部变量");
  if (valueStores.some((x) => x !== ret)) return bad("写入缓存的值不是函数返回的值");
  const shape = returnShapeProblem(fn, name, ret, reads, writes);
  if (shape) return bad(shape);
  const calls = collectCalls(root, outer);
  if (!calls.ok) return bad(calls.reason);
  const byKey = /* @__PURE__ */ new Map();
  const types = /* @__PURE__ */ new Set();
  for (const args of calls.sites) {
    if (args.length <= j) return bad("有调用点没有传入缓存键对应的实参");
    const pk = args[j];
    types.add(pk.type);
    if (adjusted && (!libExports$1.isNumericLiteral(pk) || !Number.isFinite(pk.value))) return bad("键对应的实参不全是有限数字");
    if (integerKeyArgs && (!libExports$1.isNumericLiteral(pk) || !Number.isSafeInteger(pk.value))) return bad("键由形参和数组元素拼成时，键对应的实参必须全是整数");
    if (libExports$1.isNumericLiteral(pk)) {
      const pv = pk.value + delta;
      const numericKeys = eHasString ? [] : eNumbers.length > 0 ? eNumbers.map((m) => pv + m) : other ? [] : [pv];
      if (initKinds.has("arguments")) {
        const hitArg = numericKeys.find((k2) => Number.isInteger(k2) && k2 >= 0 && k2 < outer.node.params.length);
        if (hitArg !== void 0) return bad(`缓存对象是 arguments，键 ${hitArg} 会读到第一次调用的实参`);
        const ps = Object.is(pv, -0) ? "0" : String(pv);
        const spell = (str) => keySide === "P+E" ? ps + str : str + ps;
        const isArgIndex = (ks) => /^(0|[1-9][0-9]*)$/.test(ks) && Number(ks) < outer.node.params.length;
        if (eString !== null && isArgIndex(spell(eString))) return bad(`缓存对象是 arguments，键 "${spell(eString)}" 会读到第一次调用的实参`);
        for (const str of eDigitStrings) if (isArgIndex(spell(str))) return bad(`缓存对象是 arguments，键 "${spell(str)}" 会读到第一次调用的实参`);
      }
    } else {
      return bad("键对应的实参不是数字：字符串实参拼成的键可能与缓存对象自带的属性（length、constructor 等）同名");
    }
    const rest = JSON.stringify(args.filter((_, i) => i !== j).map(litKey));
    const k = litKey(pk);
    if (byKey.has(k) && byKey.get(k) !== rest) return bad(`同一个键实参 ${pk.value} 配了不同的其余实参：缓存键没有覆盖全部参数`);
    byKey.set(k, rest);
  }
  if (types.size > 1) return bad("键对应的实参类型不一致，P + E 可能把不同的实参映射到同一个键");
  return {
    ok: true,
    cache: name,
    key: kb.identifier.name,
    keyParam: pId.name,
    writes,
    callSites: calls.sites.length,
    assumptions,
    recipe: { cacheName: name, paramIndex: j, delta, side: keySide, e: eRecipe }
  };
}
function arrayReadOnlyProblem(ab) {
  const name = ab.identifier.name;
  for (const ref of ab.referencePaths) {
    const m = ref.parentPath;
    if (!m?.isMemberExpression() || m.node.object !== ref.node) return `字符串数组 ${name} 被当作值使用（第 ${ref.node.loc?.start.line ?? "?"} 行），可能在别处被改写`;
    const use = m.parentPath;
    const u = use.node;
    const isRead = use.isVariableDeclarator() && u === use.node && u.init === m.node || use.isAssignmentExpression() && u.right === m.node || use.isBinaryExpression() || use.isLogicalExpression() || use.isConditionalExpression() || use.isSequenceExpression() || use.isReturnStatement() || use.isUnaryExpression() && u.operator !== "delete" || use.isCallExpression() && u.arguments.includes(m.node) || use.isMemberExpression() && u.object === m.node && !use.parentPath?.isAssignmentExpression();
    if (!isRead) return `字符串数组 ${name} 出现在读取以外的位置（第 ${m.node.loc?.start.line ?? "?"} 行），可能被写入或调用方法`;
  }
  return null;
}
function helperReturnedArray(hp) {
  const body = hp.get("body").get("body");
  const last = body[body.length - 1];
  if (!last?.isReturnStatement()) return null;
  let returns = 0;
  hp.get("body").traverse({ Function(p) {
    p.skip();
  }, ReturnStatement() {
    returns++;
  } });
  if (returns !== 1) return null;
  const arg = last.get("argument");
  if (arg.node && provablyArrayNode(arg.node)) return arg;
  const name = hp.node.id?.name;
  if (!name || !arg.isCallExpression() || !libExports$1.isIdentifier(arg.node.callee, { name }) || arg.node.arguments.length > 0) return null;
  const hb = hp.parentPath.scope.getBinding(name);
  if (!hb || hb.constantViolations.length !== 1) return null;
  const assign = hb.constantViolations[0].node;
  if (!libExports$1.isAssignmentExpression(assign) || !libExports$1.isFunctionExpression(assign.right)) return null;
  const inner = assign.right.body.body;
  if (inner.length !== 1 || !libExports$1.isReturnStatement(inner[0]) || !libExports$1.isIdentifier(inner[0].argument)) return null;
  if (assign.right.params.length > 0) return null;
  const innerFn = hb.constantViolations[0].get("right");
  const xb = innerFn.scope.getBinding(inner[0].argument.name);
  if (!xb || xb.scope !== hp.scope || xb.constantViolations.length > 0 || !xb.path.isVariableDeclarator()) return null;
  const init = xb.path.get("init");
  return init.node && provablyArrayNode(init.node) ? init : null;
}
function provablyArrayNode(n) {
  if (libExports$1.isArrayExpression(n)) return true;
  if (!libExports$1.isCallExpression(n)) return false;
  const c = n.callee;
  if (libExports$1.isMemberExpression(c)) return !c.computed && libExports$1.isIdentifier(c.property, { name: "concat" }) && libExports$1.isArrayExpression(c.object) && n.arguments.every((a) => provablyArrayNode(a));
  if (!libExports$1.isFunctionExpression(c) || n.arguments.length > 0) return false;
  const body = c.body.body;
  const last = body[body.length - 1];
  return libExports$1.isReturnStatement(last) && !!last.argument && provablyArrayNode(last.argument) && body.slice(0, -1).every((s) => !libExports$1.isReturnStatement(s));
}
function helperArrayElements(ab, assumptions) {
  if (!ab.path.isVariableDeclarator()) return null;
  const init = ab.path.node.init;
  if (!libExports$1.isCallExpression(init) || !libExports$1.isIdentifier(init.callee)) return null;
  const hb = ab.path.scope.getBinding(init.callee.name);
  const hp = hb?.path;
  if (!hp || !hp.isFunctionDeclaration()) return null;
  const returned = helperReturnedArray(hp);
  if (!returned) return null;
  const positions = [];
  let ok = true;
  const literalValue = (n) => libExports$1.isStringLiteral(n) ? n.value : libExports$1.isNumericLiteral(n) ? n.value : void 0;
  const collect = (p) => {
    for (const el of p.node.elements) {
      const lit = literalValue(el);
      if (lit !== void 0) {
        positions.push(/* @__PURE__ */ new Set([lit]));
        continue;
      }
      if (libExports$1.isIdentifier(el)) {
        const b = p.scope.getBinding(el.name);
        const v = b?.path.isVariableDeclarator() ? literalValue(b.path.node.init) : void 0;
        if (b && v !== void 0 && declaredBeforeAnyCall(b)) {
          const assigned = b.constantViolations.map((c) => libExports$1.isAssignmentExpression(c.node, { operator: "=" }) ? literalValue(c.node.right) : void 0);
          if (assigned.some((x) => x === void 0)) {
            ok = false;
            continue;
          }
          positions.push(/* @__PURE__ */ new Set([v, ...assigned]));
          if (assigned.length > 0) assumptions.push(`数组元素 ${el.name} 还会被赋值为 ${assigned.map((x) => JSON.stringify(x)).join("、")}，已按它的全部可能取值检查键的单射`);
          continue;
        }
      }
      ok = false;
    }
  };
  if (returned.isArrayExpression()) collect(returned);
  returned.traverse({ ArrayExpression(p) {
    collect(p);
  } });
  if (!ok || positions.length === 0) return null;
  assumptions.push(`字符串数组在包装之外仍可被改动（辅助函数 ${init.callee.name} 被交给其他代码，qccqcc 为加载时的旋转），按只被轮换、不写入新值处理`);
  const seen2 = /* @__PURE__ */ new Set();
  let duplicate = null;
  for (const set of positions) for (const v of set) {
    if (seen2.has(v) && duplicate === null) duplicate = v;
    seen2.add(v);
  }
  return { values: [...seen2], duplicate };
}
function declaredBeforeAnyCall(b) {
  if (b.kind !== "var" || !b.scope.path.isProgram()) return false;
  const stmts = b.scope.path.get("body");
  const idx = stmts.findIndex((s) => s.node === b.path.parentPath?.node);
  if (idx < 0) return false;
  const simpleTarget = (n) => libExports$1.isIdentifier(n) || libExports$1.isMemberExpression(n) && !n.computed && libExports$1.isIdentifier(n.property) && simpleTarget(n.object);
  const literalAssign = (e) => libExports$1.isAssignmentExpression(e, { operator: "=" }) && simpleTarget(e.left) && isLit(e.right);
  for (const st of stmts.slice(0, idx)) {
    const n = st.node;
    if (libExports$1.isFunctionDeclaration(n) || libExports$1.isEmptyStatement(n)) continue;
    if (libExports$1.isVariableDeclaration(n) && n.kind === "var" && n.declarations.every((d) => libExports$1.isIdentifier(d.id) && (!d.init || isLit(d.init)))) continue;
    if (libExports$1.isExpressionStatement(n) && (literalAssign(n.expression) || libExports$1.isSequenceExpression(n.expression) && n.expression.expressions.every(literalAssign))) continue;
    return false;
  }
  return true;
}
function elementsInjectiveProblem(ev, side) {
  if (ev.duplicate !== null) return `字符串数组里不同位置可能取到同一个值 ${JSON.stringify(ev.duplicate)}，旋转后同一个首元素可能对应不同的数组排列`;
  const elements = ev.values.filter((v) => typeof v === "string");
  const numbers = ev.values.filter((v) => typeof v === "number");
  const set = new Set(elements);
  if (set.has("")) return "字符串数组里有空字符串";
  if (numbers.length > 1) return `数组元素可能取到多个数字（${numbers.slice(0, 3).join("、")}），P + 数字会同键`;
  if (numbers.length === 1) {
    if (!Number.isSafeInteger(numbers[0])) return `数组元素可能取到非整数 ${numbers[0]}`;
    const digitLike = elements.find((e) => (side === "P+E" ? /^[0-9]+$/ : /^-?[0-9]*$/).test(e));
    if (digitLike !== void 0) return `数组元素可能取到数字 ${numbers[0]}，又有全是数字的字符串元素 ${JSON.stringify(digitLike)}，两类键可能相同`;
  }
  for (const e of elements) {
    if (side === "P+E") {
      const digits = /^[0-9]+/.exec(e)?.[0].length ?? 0;
      for (let k = 1; k <= digits; k++) {
        if (set.has(e.slice(k))) return `数组元素 ${JSON.stringify(e.slice(0, 16))} 等于数字 ${JSON.stringify(e.slice(0, k))} 加另一个元素，形参与它们拼接后会同键`;
      }
    } else {
      for (let j = e.length - 1; j >= 1 && /^-?[0-9]*$/.test(e.slice(j)); j--) {
        if (set.has(e.slice(0, j))) return `数组元素 ${JSON.stringify(e.slice(0, 16))} 等于另一个元素加 ${JSON.stringify(e.slice(j))}，与形参拼接后会同键`;
      }
    }
  }
  return null;
}
function returnShapeProblem(fn, cacheName, ret, reads, writes) {
  const body = fn.node.body.body;
  const last = body[body.length - 1];
  const seq = libExports$1.isSequenceExpression(last.argument) ? last.argument.expressions : null;
  if (!seq || seq.length !== 2 || !libExports$1.isIdentifier(seq[1], { name: ret.identifier.name })) return "解码函数末尾不是 return 条件表达式, X 的形状";
  const cond = seq[0];
  if (reads.length !== 1) return "缓存读取不止一处";
  const L = reads[0].identifier.name;
  const X = ret.identifier.name;
  if (!libExports$1.isConditionalExpression(cond) || !libExports$1.isUnaryExpression(cond.test, { operator: "!" }) || !libExports$1.isIdentifier(cond.test.argument, { name: L })) return "命中判断不是 !L ? 未命中 : 命中";
  if (!libExports$1.isAssignmentExpression(cond.alternate, { operator: "=" }) || !libExports$1.isIdentifier(cond.alternate.left, { name: X }) || !libExports$1.isIdentifier(cond.alternate.right, { name: L })) return "命中分支不是单纯的 X = L";
  const miss = libExports$1.isSequenceExpression(cond.consequent) ? cond.consequent.expressions : [cond.consequent];
  const store = miss[miss.length - 1];
  const memberWrites = writes.filter((w) => libExports$1.isAssignmentExpression(w) && libExports$1.isMemberExpression(w.left));
  if (memberWrites.length !== 1 || memberWrites[0] !== store) return `未命中分支的最后一步不是唯一的一次 ${cacheName}[K] = X`;
  const readStmt = reads[0].path.parentPath.node;
  for (const v of ret.constantViolations) {
    if (v.getFunctionParent()?.node !== fn.node) return `返回值 ${X} 在嵌套函数里被改写`;
    if (v.node === cond.alternate) continue;
    const s = v.node.start ?? 0;
    if (s < (readStmt.start ?? 0)) continue;
    if (s >= (cond.consequent.start ?? 0) && s < (store.start ?? 0)) continue;
    return `返回值 ${X} 在缓存读取之后、写入缓存之外的位置被改写（第 ${v.node.loc?.start.line ?? "?"} 行）`;
  }
  return null;
}
function collectCalls(root, outer) {
  const family = /* @__PURE__ */ new Set([root]);
  const sites = [];
  const queue = [root];
  const lastStmt = outer.node.body.body[outer.node.body.body.length - 1];
  const delegation = lastStmt.argument.expressions[1];
  while (queue.length) {
    const b = queue.shift();
    for (const ref of b.referencePaths) {
      const par = ref.parentPath;
      if (ref.findParent((q) => q.isWithStatement())) return { ok: false, reason: `解码函数或别名 ${ref.node.name} 出现在 with 语句里（第 ${ref.node.loc?.start.line ?? "?"} 行）` };
      if (isWithin(ref, outer)) {
        if (par.node === delegation && delegation.callee === ref.node) continue;
        if (par.isMemberExpression() && par.node.object === ref.node) continue;
        return { ok: false, reason: `包装 ${root.identifier.name} 在自身内部第 ${ref.node.loc?.start.line ?? "?"} 行被当作值使用` };
      }
      if (par.isVariableDeclarator() && par.node.init === ref.node && libExports$1.isIdentifier(par.node.id)) {
        const nb = par.scope.getBinding(par.node.id.name);
        if (!nb || nb.constantViolations.length > 0) return { ok: false, reason: `别名 ${par.node.id.name} 被改写` };
        if (!family.has(nb)) {
          family.add(nb);
          queue.push(nb);
        }
        continue;
      }
      if (par.isCallExpression() && par.node.callee === ref.node) {
        if (!par.node.arguments.every((a) => isLit(a))) return { ok: false, reason: `第 ${par.node.loc?.start.line ?? "?"} 行以非字面量实参调用了解码函数` };
        sites.push(par.node.arguments);
        continue;
      }
      return { ok: false, reason: `解码函数 ${ref.node.type === "Identifier" ? ref.node.name : ""} 在第 ${ref.node.loc?.start.line ?? "?"} 行被当作值使用` };
    }
  }
  for (const e of programIndex(outer).evals) {
    const visible = [...family].filter((b) => isWithin(e, b.scope.path) && e.scope.getBinding(b.identifier.name) === b);
    if (visible.length === 0) continue;
    const writes = evalWrites(e);
    if (writes === null) {
      if (visible.some((b) => !b.scope.path.isProgram())) return { ok: false, reason: "能看见解码函数别名的 eval 内容无法读取" };
      continue;
    }
    const arg = e.node.arguments[0];
    const src = libExports$1.isStringLiteral(arg) ? arg.value : libExports$1.isTemplateLiteral(arg) ? arg.quasis[0]?.value.cooked ?? "" : "";
    const names = new Set(visible.map((b) => b.identifier.name));
    let failure = null;
    const ast = libExports$2.parse(src, { sourceType: "script" });
    const rewritten = visible.find((b) => writes.has(b.identifier.name));
    if (rewritten) return { ok: false, reason: `eval 代码改写了解码函数的别名 ${rewritten.identifier.name}` };
    let shadow = null;
    traverse$1(ast, {
      Scopable(p) {
        if (shadow) return;
        for (const n of Object.keys(p.scope.bindings)) if (names.has(n)) {
          shadow = n;
          p.stop();
          return;
        }
      }
    });
    if (shadow) return { ok: false, reason: `eval 代码里声明了与解码函数别名同名的 ${shadow}，按名字收集的调用点不可靠` };
    for (let round = 0; round < 4; round++) {
      traverse$1(ast, {
        VariableDeclarator(p) {
          if (libExports$1.isIdentifier(p.node.init) && names.has(p.node.init.name) && libExports$1.isIdentifier(p.node.id)) names.add(p.node.id.name);
        }
      });
    }
    traverse$1(ast, {
      AssignmentExpression(p) {
        if (!failure && libExports$1.isIdentifier(p.node.left) && names.has(p.node.left.name)) failure = `eval 代码改写了别名 ${p.node.left.name}`;
      },
      WithStatement() {
        if (!failure) failure = "eval 代码里有 with 语句";
      }
    });
    traverse$1(ast, {
      Identifier(p) {
        if (failure || !names.has(p.node.name) || !p.isReferencedIdentifier()) return;
        const par = p.parentPath;
        if (par.isVariableDeclarator() && par.node.init === p.node) return;
        if (par.isCallExpression() && par.node.callee === p.node) {
          if (!par.node.arguments.every((a) => isLit(a))) failure = "eval 代码以非字面量实参调用了解码函数";
          else sites.push(par.node.arguments);
          return;
        }
        failure = "eval 代码把解码函数当作值使用";
      }
    });
    if (failure) return { ok: false, reason: failure };
  }
  return { ok: true, sites };
}
function constNumber(n) {
  if (!n) return null;
  if (libExports$1.isNumericLiteral(n)) return n.value;
  if (libExports$1.isParenthesizedExpression(n)) return constNumber(n.expression);
  if (libExports$1.isUnaryExpression(n) && (n.operator === "-" || n.operator === "+")) {
    const v = constNumber(n.argument);
    return v === null ? null : n.operator === "-" ? -v : v;
  }
  if (libExports$1.isBinaryExpression(n) && (n.operator === "+" || n.operator === "-" || n.operator === "*")) {
    const a = constNumber(n.left);
    const b = constNumber(n.right);
    if (a === null || b === null) return null;
    return n.operator === "+" ? a + b : n.operator === "-" ? a - b : a * b;
  }
  return null;
}
function cacheShapeRecipe(entryFn) {
  let fn = null;
  let root = null;
  if (entryFn.isFunctionDeclaration() && entryFn.node.id) {
    const b = entryFn.parentPath?.scope.getBinding(entryFn.node.id.name);
    if (!b || b.path.node !== entryFn.node || b.constantViolations.length !== 1) return null;
    const v = b.constantViolations[0];
    if (!v.isAssignmentExpression({ operator: "=" }) || !isWithin(v, entryFn)) return null;
    const right = v.get("right");
    if (!right.isFunctionExpression()) return null;
    fn = right;
    root = b;
  } else {
    const assign = entryFn.parentPath;
    if (!assign?.isAssignmentExpression({ operator: "=" }) || !libExports$1.isIdentifier(assign.node.left)) return null;
    const b = assign.scope.getBinding(assign.node.left.name);
    if (!b || !isSelfReplacementOf(b, entryFn)) return null;
    fn = entryFn;
    root = b;
  }
  const outerScope = root.path.scope;
  const inner = fn;
  const caches = /* @__PURE__ */ new Set();
  const reads = [];
  inner.traverse({
    Function(p) {
      p.skip();
    },
    AssignmentExpression(p) {
      const r = p.node.right;
      if (!libExports$1.isIdentifier(p.node.left) || !(libExports$1.isIdentifier(r, { name: "arguments" }) || libExports$1.isObjectExpression(r) && r.properties.length === 0 || libExports$1.isArrayExpression(r) && r.elements.length === 0)) return;
      const b = p.scope.getBinding(p.node.left.name);
      if (b && b.scope === outerScope && b !== root) caches.add(b);
    },
    VariableDeclarator(p) {
      const init = p.node.init;
      if (!libExports$1.isMemberExpression(init) || !init.computed || !libExports$1.isIdentifier(init.object) || !libExports$1.isIdentifier(init.property)) return;
      const b = p.scope.getBinding(init.object.name);
      if (b) reads.push({ cache: b, key: init.property });
    }
  });
  for (const rd of reads) {
    if (!caches.has(rd.cache)) continue;
    const kb = inner.scope.getBinding(rd.key.name);
    if (!kb || kb.scope !== inner.scope || !kb.path.isVariableDeclarator() || kb.constantViolations.length > 0) continue;
    const init = kb.path.node.init;
    let pId = null;
    let other = null;
    if (libExports$1.isIdentifier(init)) pId = init;
    else if (libExports$1.isBinaryExpression(init, { operator: "+" })) {
      if (libExports$1.isIdentifier(init.left) && inner.scope.getBinding(init.left.name)?.kind === "param") {
        pId = init.left;
        other = init.right;
      } else if (libExports$1.isIdentifier(init.right) && inner.scope.getBinding(init.right.name)?.kind === "param") {
        pId = init.right;
        other = init.left;
      }
    }
    const pb = pId ? inner.scope.getBinding(pId.name) : void 0;
    if (!pId || !pb || pb.kind !== "param" || pb.scope !== inner.scope) continue;
    const side = libExports$1.isIdentifier(init) || libExports$1.isBinaryExpression(init) && init.left === pId ? "P+E" : "E+P";
    let e = null;
    if (other) {
      if (libExports$1.isNumericLiteral(other) || libExports$1.isStringLiteral(other)) e = { kind: "literal", value: other.value };
      else if (libExports$1.isIdentifier(other)) {
        const eb = inner.scope.getBinding(other.name);
        const einit = eb?.path.isVariableDeclarator() ? eb.path.node.init : null;
        if (!eb || eb.scope !== inner.scope || eb.constantViolations.length > 0 || !libExports$1.isMemberExpression(einit) || !einit.computed || !libExports$1.isIdentifier(einit.object)) continue;
        const ab = inner.scope.getBinding(einit.object.name);
        const idx = constNumber(einit.property);
        if (!ab || ab.scope !== outerScope || idx === null || !Number.isInteger(idx) || idx < 0) continue;
        e = { kind: "array", arrayName: einit.object.name, index: idx };
      } else continue;
    }
    let delta = 0;
    if (pb.constantViolations.length > 1) continue;
    if (pb.constantViolations.length === 1) {
      const n = pb.constantViolations[0].node;
      if (!libExports$1.isAssignmentExpression(n, { operator: "=" }) || !libExports$1.isBinaryExpression(n.right) || n.right.operator !== "-" && n.right.operator !== "+" || !libExports$1.isIdentifier(n.right.left, { name: pId.name })) continue;
      const c = constNumber(n.right.right);
      if (c === null) continue;
      delta = (n.right.operator === "-" ? -1 : 1) * c;
    }
    const j = inner.node.params.findIndex((p) => libExports$1.isIdentifier(p, { name: pId.name }));
    if (j < 0) continue;
    return { cacheName: rd.cache.identifier.name, paramIndex: j, delta, side, e };
  }
  return null;
}
function applyPrivateCache(fn, feats) {
  if (!feats.blocking.some((f) => f.category === "outer-state-write")) return feats;
  const root = wrapperRootOf(fn);
  if (!root) return feats;
  const outer = root.path;
  const targets = /* @__PURE__ */ new Set();
  fn.traverse({
    AssignmentExpression(p) {
      let left = p.node.left;
      while (libExports$1.isMemberExpression(left)) left = left.object;
      if (!libExports$1.isIdentifier(left)) return;
      const b = p.scope.getBinding(left.name);
      if (b && b.scope === outer.scope && b !== root) targets.add(b);
    }
  });
  const proofs = [...targets].map((b) => proveCache(fn, root, b));
  const proven = /* @__PURE__ */ new Set();
  for (const pr of proofs) if (pr.ok) for (const w of pr.writes) proven.add((w.loc?.start.line ?? 0) + ":" + (w.loc?.start.column ?? 0));
  if (proven.size === 0) return { ...feats, privateCaches: proofs };
  const blocking = [];
  const notes = [...feats.notes];
  for (const f of feats.blocking) {
    if (f.category === "outer-state-write" && proven.has(f.line + ":" + f.column)) {
      const pr = proofs.find((x) => x.ok && x.writes.some((w) => w.loc?.start.line === f.line && w.loc?.start.column === f.column));
      notes.push({ ...f, category: "self-memoization", message: `${f.message}：可证明的私有取值缓存（${pr.cache}[${pr.key}]，键由形参 ${pr.keyParam} 唯一确定，${pr.callSites} 个调用点的实参覆盖检查通过）${pr.assumptions.length ? "；前提：" + pr.assumptions.join("；") : ""}，降为备注` });
    } else blocking.push(f);
  }
  return { ...feats, blocking, notes, privateCaches: proofs };
}
const DEFAULT_MIN_OBSERVATIONS = 2;
const SAMPLE_LIMIT = 5;
const CACHE_MAX = 16;
function groupKey(c) {
  return [c.scriptId, c.functionLocation.lineNumber, c.functionLocation.columnNumber, c.functionName, JSON.stringify(c.arguments)].join("|");
}
function functionKey(c) {
  return [c.scriptId, c.functionLocation.lineNumber, c.functionLocation.columnNumber, c.functionName].join("|");
}
const COMPARABLE_TYPES = /* @__PURE__ */ new Set(["string", "number", "boolean", "undefined", "null", "bigint"]);
function isComparableValue(v) {
  return !!v && COMPARABLE_TYPES.has(v.type);
}
function findArgumentProblem(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.type === "missing") return { code: "argument-missing", message: `参数[${i}] 缺失：无法从函数局部作用域读取` };
    if (a.truncated) return { code: "argument-truncated", message: `参数[${i}] 被截断，不是完整值` };
    if (!isComparableValue(a)) return { code: "argument-not-comparable", message: `参数[${i}] 的类型是 ${a.type}，只有描述，无法判断两次调用是不是同一个值` };
  }
  return null;
}
function findReturnProblem(success) {
  for (const c of success) {
    const r = c.returnValue;
    if (!r) return { code: "return-missing", message: "成功记录里没有返回值" };
    if (r.truncated) return { code: "return-truncated", message: "返回值被截断，不是完整值" };
    if (!isComparableValue(r)) return { code: "return-not-comparable", message: `返回值类型是 ${r.type}，只有描述，无法验证` };
  }
  return null;
}
const analysisCache = /* @__PURE__ */ new Map();
const keyMemo = /* @__PURE__ */ new Map();
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
function analysisOf(script) {
  let memo = keyMemo.get(script.scriptId);
  if (!memo || memo.source !== script.source) {
    if (keyMemo.size >= CACHE_MAX * 2) {
      const oldestKey = keyMemo.keys().next().value;
      if (oldestKey !== void 0) keyMemo.delete(oldestKey);
    }
    memo = { source: script.source, key: script.scriptId + ":" + script.source.length + ":" + hashString(script.source) };
    keyMemo.set(script.scriptId, memo);
  }
  const key = memo.key;
  const cached = analysisCache.get(key);
  if (cached) return cached;
  let ast = null;
  let error;
  try {
    ast = parseCode(script.source);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  const a = { ast, error, fns: /* @__PURE__ */ new Map() };
  if (analysisCache.size >= CACHE_MAX) {
    const oldest = analysisCache.keys().next().value;
    if (oldest !== void 0) analysisCache.delete(oldest);
  }
  analysisCache.set(key, a);
  return a;
}
function getScriptAst(script) {
  const a = analysisOf(script);
  return { ast: a.ast, error: a.error };
}
function getFunctionInfo(script, entry) {
  const a = analysisOf(script);
  const k = entry.lineNumber + ":" + entry.columnNumber;
  const cached = a.fns.get(k);
  if (cached) return cached;
  let info;
  if (!a.ast) {
    info = { found: "not-found", name: null, features: null };
  } else {
    const hits = findFunctionPathsByEntry(a.ast, entry);
    if (hits.length === 0) info = { found: "not-found", name: null, features: null };
    else if (hits.length > 1) info = { found: "ambiguous", name: null, features: null };
    else info = { found: "found", name: resolveFunctionName(hits[0]), features: applyPrivateCache(hits[0], analyzeFunctionFeatures(hits[0])) };
  }
  a.fns.set(k, info);
  return info;
}
function checkSingleObservation(script, rec2, locs, info, warnings, checkArguments = false) {
  const fails = [];
  const bad = (code, message) => {
    fails.push({ code: "single-obs:" + code, message });
  };
  if ((script.startLine ?? 0) !== 0 || (script.startColumn ?? 0) !== 0) {
    bad("script-identity", "脚本在文档中有起始偏移（内联脚本），运行时位置与源码位置的换算未验证，脚本身份无法确认");
  }
  const rep = replacementOf(rec2.returnValue);
  if ("error" in rep) bad("return-not-literal", rep.error.message);
  const { ast } = getScriptAst(script);
  if (!ast) {
    bad("ast-unavailable", "脚本源码无法解析为 AST，无法做静态分析");
    return fails;
  }
  const fns = findFunctionPathsByEntry(ast, rec2.functionLocation);
  const fnUnique = info.found === "found" && fns.length === 1;
  let wrappedArgs = null;
  if (locs.length !== 1) {
    bad("call-location", locs.length === 0 ? "没有可用的调用位置，无法绑定到源码中的调用点" : `有 ${locs.length} 个调用位置，单次观测只能对应一个调用点`);
  } else {
    const hits = findCallPathsAt(ast, locs[0]);
    if (hits.length !== 1) {
      bad("call-site", hits.length === 0 ? "调用位置映射不到任何 CallExpression" : `调用位置对应 ${hits.length} 个 CallExpression，无法唯一确定`);
    } else if (hits[0].kind !== "call-start") {
      bad("call-site", "调用位置对应的是成员调用或其他形式，不是对解码函数（或其别名）的普通调用，无法确认等价");
    } else if (fnUnique) {
      const identity = resolveCalleeIdentity(hits[0].path, fns[0]);
      if (!identity.ok) {
        const w = resolveWrappedCall(hits[0].path, fns[0]);
        if (w.ok) wrappedArgs = w.args;
        else bad("call-site", identity.message);
      } else if (hasConstMemberArgs(hits[0].path)) wrappedArgs = callArgValues(hits[0].path);
    }
    if (checkArguments && wrappedArgs) {
      const ac = checkArgValues(wrappedArgs, rec2.arguments);
      if (!ac.ok) bad("call-arguments", ac.message);
    } else if (checkArguments && hits.length === 1 && hits[0].kind === "call-start") {
      const callNode = hits[0].path.node;
      if (callNode.arguments.length > rec2.arguments.length) bad("call-arguments", `调用位置传了 ${callNode.arguments.length} 个参数，记录里只有 ${rec2.arguments.length} 个`);
      for (let i = 0; i < rec2.arguments.length; i++) {
        const ac = checkArg(callNode.arguments[i], rec2.arguments[i], i);
        if (!ac.ok) {
          bad("call-arguments", ac.message);
          break;
        }
      }
    }
  }
  if (!fnUnique) {
    bad("function-analysis", "无法唯一定位并静态分析解码函数");
    return fails;
  }
  const fn = fns[0];
  for (const m of outerMutableReadsFor(fn).slice(0, 3)) bad("outer-mutable-state", m);
  const h = helperReportFor(fn, MAX_HELPER_DEPTH);
  if (h.blocking.length > 0) bad("helper-side-effects", `被调用的辅助函数存在副作用或外部依赖：${h.blocking.slice(0, 3).join("；")}`);
  if (h.unresolved.length > 0) bad("helper-unresolved", `辅助函数无法完整解析：${h.unresolved.slice(0, 3).join("；")}。单次观测不接受无法解析的辅助函数`);
  if (fails.length === 0 && h.analyzed.length > 0) warnings.push({ code: "helpers-analyzed", message: `已静态分析的辅助函数：${h.analyzed.join(", ")}` });
  return fails;
}
function evaluateGroup(allRecs, script, minObs, captureActive, allowSingle) {
  const blockedManual = allRecs.filter((c) => c.origin === "manual" && c.captureStatus !== "success");
  const onlyBlocked = blockedManual.length > 0 && blockedManual.length === allRecs.length;
  const recs = blockedManual.length > 0 && !onlyBlocked ? allRecs.filter((c) => !blockedManual.includes(c)) : allRecs;
  const first = recs[0];
  const success = recs.filter((c) => c.captureStatus === "success").sort((a, b) => a.firstSeq - b.firstSeq);
  const failedRecs = recs.filter((c) => c.captureStatus !== "success");
  const reasons = [];
  const warnings = [];
  const autoObservations = success.filter((c) => c.origin !== "manual").reduce((s, c) => s + c.count, 0);
  const observations = autoObservations > 0 ? autoObservations : success.length > 0 ? 1 : 0;
  const failedObservations = failedRecs.reduce((s, c) => s + c.count, 0);
  if (blockedManual.length > 0 && !onlyBlocked) {
    warnings.push({ code: "manual-evaluation-blocked", message: `有 ${blockedManual.length} 个调用点的手动求值被 V8 的 throwOnSideEffect 拒绝：这些调用点没有证据，不参与判定，也不会被替换` });
  }
  const distinct = new Set(success.map((c) => JSON.stringify(c.returnValue))).size;
  const locs = [];
  for (const c of recs) {
    const list = c.callLocations ?? (c.callLocation.lineNumber >= 0 ? [c.callLocation] : []);
    for (const p of list) {
      if (!locs.some((q) => q.lineNumber === p.lineNumber && q.columnNumber === p.columnNumber)) locs.push({ lineNumber: p.lineNumber, columnNumber: p.columnNumber });
    }
  }
  const truncated = recs.some((c) => c.callLocationsTruncated === true);
  if (truncated) warnings.push({ code: "call-locations-truncated", message: "调用位置列表被截断：只列出了已记录的位置，不代表这是全部调用点" });
  if (script && ((script.startLine ?? 0) !== 0 || (script.startColumn ?? 0) !== 0)) {
    warnings.push({ code: "script-offset", message: "脚本在文档中有起始偏移（内联脚本），运行时位置与源码位置的换算未验证，不会进入可替换候选" });
  }
  const info = script && success.length > 0 ? getFunctionInfo(script, first.functionLocation) : null;
  const rawBlocking = info?.features?.blocking ?? [];
  const blocking = effectiveBlocking(rawBlocking, success);
  if (blocking.length < rawBlocking.length) warnings.push({ code: "sandbox-random-guarded", message: "解码函数里出现了 Math.random，但这组值全部由沙箱算出：沙箱里 Math.random 一调用就抛错，算出值的路径上没有用到随机数" });
  let status;
  let evidence = "none";
  let verifiedLocations;
  if (!script) {
    status = "failed";
    reasons.push({ code: "stale-script", message: `脚本 ${first.scriptId} 不在当前脚本集合中（页面已刷新或脚本已被替换），这条旧记录不参与验证` });
  } else if (onlyBlocked) {
    status = "insufficient";
    const why = Array.from(new Set(blockedManual.map((c) => c.reason ?? "side-effect-blocked"))).slice(0, 3).join("; ");
    reasons.push({ code: "side-effect-blocked", message: `手动求值被 V8 的 throwOnSideEffect 拒绝（可能有副作用），没有任何可用的观测：${why}。证据不足，不会进入替换候选` });
  } else if (success.length === 0) {
    status = "failed";
    const why = Array.from(new Set(failedRecs.map((c) => c.reason ?? "unknown"))).slice(0, 3).join("；");
    reasons.push({ code: "capture-failed", message: `没有任何一次成功捕获：${why}` });
  } else {
    const fi = info;
    const argProblem = findArgumentProblem(first.arguments);
    const retProblem = findReturnProblem(success);
    if (argProblem) {
      status = "failed";
      reasons.push(argProblem);
    } else if (retProblem) {
      status = "failed";
      reasons.push(retProblem);
    } else if (fi.found === "not-found") {
      status = "failed";
      reasons.push({ code: "function-not-found", message: "当前脚本源码里找不到入口位置对应的函数：脚本内容可能已变化，或位置不是这个脚本的" });
    } else if (fi.found === "ambiguous") {
      status = "insufficient";
      reasons.push({ code: "function-ambiguous", message: "入口位置对应多个函数，无法确定捕获的是哪一个" });
    } else if (fi.name !== first.functionName) {
      status = "failed";
      reasons.push({ code: "function-identity-mismatch", message: `记录里的函数名是 ${first.functionName}，源码该位置的函数是 ${fi.name ?? "(匿名)"}：可能捕获到了别的函数` });
    } else if (distinct > 1) {
      status = "unstable";
      const samples = success.slice(0, SAMPLE_LIMIT).map((c) => `${fmtValue(c.returnValue)}×${c.count}`).join("、");
      reasons.push({ code: "same-args-different-returns", message: `同一组参数出现 ${distinct} 个不同返回值：${samples}。原因未确定（可能是状态、时间或随机依赖，也可能是数组旋转前后），不能直接用于替换` });
      for (const f of blocking.slice(0, 3)) reasons.push({ code: "hint:" + f.category, message: `静态线索（仅供参考）：${f.message}` });
      const latest = success.reduce((a, b) => b.lastSeq > a.lastSeq ? b : a);
      const othersLast = Math.max(...success.filter((c) => c !== latest).map((c) => c.lastSeq));
      if (latest.firstSeq > othersLast && latest.count >= 2) {
        warnings.push({ code: "settled-tail", message: `最近 ${latest.count} 次观测都返回 ${fmtValue(latest.returnValue)}，此前出现过其他值：可能是状态变化后稳定，但不能据此认定为稳定映射` });
      }
    } else if (blocking.length > 0) {
      status = "unstable";
      reasons.push({ code: "dependency-suspected", message: `同参数的观测值一致，但静态检查发现：${blocking.slice(0, 3).map((f) => f.message).join("；")}。无法确认输出只取决于参数，按不稳定处理` });
    } else if (failedRecs.length > 0) {
      status = "insufficient";
      reasons.push({ code: "mixed-success-and-failed", message: `同参数既有成功观测（${observations} 次）也有失败捕获（${failedObservations} 次）：无法区分是函数行为还是捕获过程的问题` });
    } else if (observations < minObs || allowSingle && observations === 1) {
      const perPosition = allowSingle && observations === 1 && autoObservations === 0 && locs.length > 1 && success.every((c) => c.origin === "manual" && (c.manualSource === void 0 || c.manualSource === "evaluate" || c.manualSource === "cache-read" || c.manualSource === "sandbox") && (c.callLocations?.length ?? 0) === 1) && locs.every((l) => success.some((c) => c.callLocations[0].lineNumber === l.lineNumber && c.callLocations[0].columnNumber === l.columnNumber));
      let fails = null;
      const passingLocations = [];
      if (perPosition) {
        fails = [];
        const seenWarn = new Set(warnings.map((w) => w.code + "|" + w.message));
        for (const c of success) {
          const w = [];
          const own = checkSingleObservation(script, c, c.callLocations, fi, w, true);
          for (const f of own) {
            fails.push({ code: f.code, message: `${c.callLocations[0].lineNumber + 1}:${c.callLocations[0].columnNumber} ${f.message}` });
          }
          if (own.length === 0) passingLocations.push({ ...c.callLocations[0] });
          for (const x of w) {
            const k = x.code + "|" + x.message;
            if (!seenWarn.has(k)) {
              seenWarn.add(k);
              warnings.push(x);
            }
          }
        }
      } else if (allowSingle && observations === 1) {
        fails = checkSingleObservation(script, success[0], locs, fi, warnings);
      }
      if (fails && fails.length === 0) {
        status = "verified";
        evidence = "single-observation";
        if (perPosition) reasons.push({ code: "single-observation-per-position", message: `【单次观测 × ${locs.length} 个位置】同一组实参在 ${locs.length} 个调用位置各有一条手动记录，逐个位置通过了下面的单次观测检查` });
        reasons.push({ code: "single-observation-verified", message: `【单次观测】只观测到 1 次，没有多次一致观测作为佐证；以下条件已全部确认：调用位置唯一对应一个 CallExpression，参数完整，返回值完整且可表示为字面量，解码函数可被静态分析且辅助函数已完整解析，未发现状态、时间、随机或函数外可变状态依赖，同参数无冲突，脚本身份无偏移。这不等于多次观测验证：静态分析看不到的别名式修改（例如旋转函数通过别名改写字符串数组）无法排除。` });
      } else {
        status = allowSingle ? "insufficient" : captureActive ? "pending" : "insufficient";
        reasons.push({ code: "too-few-observations", message: `同参数只观测到 ${observations} 次，需要至少 ${minObs} 次一致观测${captureActive && !allowSingle ? "（捕获仍在进行，可能还会有新观测）" : ""}` });
        if (fails) reasons.push({ code: "single-observation-rejected", message: "【单次观测】只有 1 次观测，且未通过严格静态安全检查，按证据不足处理。未能确认的条件如下：" });
        for (const f of fails ?? []) reasons.push(f);
        if (perPosition && passingLocations.length > 0) {
          verifiedLocations = passingLocations;
          reasons.push({ code: "single-observation-partial", message: `【逐位置】整组证据不足，但有 ${passingLocations.length} 个位置只凭各自的记录独立通过了单次观测检查：只有这些位置可以进入替换候选，其余位置保留原调用` });
        }
      }
    } else if (locs.length === 0) {
      status = "insufficient";
      reasons.push({ code: "call-location-unknown", message: "没有可用的调用位置（调用方栈帧缺失），无法绑定到源码中的调用点" });
    } else {
      status = "verified";
      evidence = observations > 1 ? "multiple-observations" : "single-observation";
      reasons.push({ code: "consistent-observations", message: `同参数 ${observations} 次观测均返回同一值，数据完整，静态检查未发现时间、随机或外部状态写入` });
    }
  }
  const group = {
    id: groupKey(first),
    functionId: functionKey(first),
    scriptId: first.scriptId,
    scriptUrl: first.scriptUrl,
    functionName: first.functionName,
    functionLocation: first.functionLocation,
    arguments: first.arguments,
    status,
    reasons,
    warnings,
    observations,
    failedObservations,
    distinctReturns: distinct,
    conflict: distinct > 1,
    returnSamples: success.slice(0, SAMPLE_LIMIT).map((c) => ({ value: c.returnValue, count: c.count, firstSeq: c.firstSeq, lastSeq: c.lastSeq })),
    callLocations: locs,
    callLocationsTruncated: truncated,
    lastCapturedAt: Math.max(...recs.map((c) => c.timestamp)),
    captureKeys: allRecs.map((c) => c.key),
    functionSuspect: false,
    evidence,
    ...verifiedLocations ? { verifiedLocations } : {}
  };
  return { group, info };
}
function emptyCounts() {
  return { pending: 0, verified: 0, unstable: 0, failed: 0, insufficient: 0 };
}
function effectiveBlocking(blocking, recs) {
  const ok = recs.filter((c) => c.captureStatus === "success");
  if (ok.length === 0 || !ok.every((c) => c.origin === "manual" && c.manualSource === "sandbox")) return blocking;
  return blocking.filter((f) => !(f.category === "random-source" && /Math\.random/.test(f.message)));
}
function validateCaptures(captures, scripts, options = {}) {
  const minObs = Math.max(1, options.minObservations ?? DEFAULT_MIN_OBSERVATIONS);
  const byId = new Map(scripts.map((s) => [s.scriptId, s]));
  const buckets = /* @__PURE__ */ new Map();
  for (const c of captures) {
    const k = groupKey(c);
    const arr = buckets.get(k);
    if (arr) arr.push(c);
    else buckets.set(k, [c]);
  }
  const groups = [];
  const infos = /* @__PURE__ */ new Map();
  const recsByFn = /* @__PURE__ */ new Map();
  for (const c of captures) {
    const k = functionKey(c);
    const a = recsByFn.get(k);
    if (a) a.push(c);
    else recsByFn.set(k, [c]);
  }
  for (const recs of buckets.values()) {
    const { group, info } = evaluateGroup(recs, byId.get(recs[0].scriptId), minObs, !!options.captureActive, options.allowSingleObservation !== false);
    groups.push(group);
    if (!infos.has(group.functionId) || infos.get(group.functionId) === null && info) infos.set(group.functionId, info);
  }
  const byFn = /* @__PURE__ */ new Map();
  for (const g of groups) {
    const arr = byFn.get(g.functionId);
    if (arr) arr.push(g);
    else byFn.set(g.functionId, [g]);
  }
  const functions = [];
  for (const [fid, gs] of byFn) {
    const info = infos.get(fid) ?? null;
    const blocking = effectiveBlocking(info?.features?.blocking ?? [], recsByFn.get(fid) ?? []);
    const conflicted = gs.filter((g) => g.conflict);
    const suspect = conflicted.length > 0 || blocking.length > 0;
    const reasons = [];
    if (conflicted.length > 0) reasons.push({ code: "function-has-conflict", message: `${conflicted.length} 组参数出现同参不同值：该函数的输出可能依赖运行状态（原因未确定）` });
    for (const f of blocking.slice(0, 3)) reasons.push({ code: "function-feature:" + f.category, message: f.message });
    if (suspect) {
      for (const g of gs) {
        g.functionSuspect = true;
        g.warnings.push({ code: "function-suspect", message: "同一函数存在冲突或静态特征存疑：该函数的映射不会进入可替换候选" });
      }
    }
    const counts = emptyCounts();
    for (const g of gs) counts[g.status]++;
    const g0 = gs[0];
    functions.push({
      id: fid,
      scriptId: g0.scriptId,
      scriptUrl: g0.scriptUrl,
      functionName: g0.functionName,
      functionLocation: g0.functionLocation,
      groupCount: gs.length,
      statusCounts: counts,
      suspect,
      reasons,
      notes: (info?.features?.notes ?? []).map((f) => f.message)
    });
  }
  groups.sort((a, b) => a.functionName < b.functionName ? -1 : a.functionName > b.functionName ? 1 : (a.returnSamples[0]?.firstSeq ?? 0) - (b.returnSamples[0]?.firstSeq ?? 0));
  const byStatus = emptyCounts();
  for (const g of groups) byStatus[g.status]++;
  return { groups, functions, summary: { groups: groups.length, byStatus, suspectFunctions: functions.filter((f) => f.suspect).length } };
}
const scriptRel = "modulepreload";
const assetsURL = function(dep) {
  return "/" + dep;
};
const seen = {};
const __vitePreload = function preload(baseModule, deps, importerUrl) {
  let promise = Promise.resolve();
  if (deps && deps.length > 0) {
    let allSettled2 = function(promises) {
      return Promise.all(
        promises.map(
          (p) => Promise.resolve(p).then(
            (value) => ({ status: "fulfilled", value }),
            (reason) => ({ status: "rejected", reason })
          )
        )
      );
    };
    document.getElementsByTagName("link");
    const cspNonceMeta = document.querySelector(
      "meta[property=csp-nonce]"
    );
    const cspNonce = cspNonceMeta?.nonce || cspNonceMeta?.getAttribute("nonce");
    promise = allSettled2(
      deps.map((dep) => {
        dep = assetsURL(dep);
        if (dep in seen) return;
        seen[dep] = true;
        const isCss = dep.endsWith(".css");
        const cssSelector = isCss ? '[rel="stylesheet"]' : "";
        if (document.querySelector(`link[href="${dep}"]${cssSelector}`)) {
          return;
        }
        const link = document.createElement("link");
        link.rel = isCss ? "stylesheet" : scriptRel;
        if (!isCss) {
          link.as = "script";
        }
        link.crossOrigin = "";
        link.href = dep;
        if (cspNonce) {
          link.setAttribute("nonce", cspNonce);
        }
        document.head.appendChild(link);
        if (isCss) {
          return new Promise((res, rej) => {
            link.addEventListener("load", res);
            link.addEventListener(
              "error",
              () => rej(new Error(`Unable to preload CSS for ${dep}`))
            );
          });
        }
      })
    );
  }
  function handlePreloadError(err) {
    const e = new Event("vite:preloadError", {
      cancelable: true
    });
    e.payload = err;
    window.dispatchEvent(e);
    if (!e.defaultPrevented) {
      throw err;
    }
  }
  return promise.then((res) => {
    for (const item of res || []) {
      if (item.status !== "rejected") continue;
      handlePreloadError(item.reason);
    }
    return baseModule().catch(handlePreloadError);
  });
};
async function sha256(text) {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const { createHash } = await __vitePreload(async () => {
    const { createHash: createHash2 } = await Promise.resolve().then(() => __viteBrowserExternal);
    return { createHash: createHash2 };
  }, true ? void 0 : void 0);
  return createHash("sha256").update(text, "utf8").digest("hex");
}
const computeScriptHash = sha256;
var libExports = requireLib();
const _generate = /* @__PURE__ */ getDefaultExportFromCjs(libExports);
var nodesExports = requireNodes();
const COMPOUND = /* @__PURE__ */ new Set([
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
  "TryStatement",
  "LabeledStatement",
  "WithStatement"
]);
const isCompound = (n) => !!n && COMPOUND.has(n.type);
function lastStatement(s) {
  const body = s?.body;
  return body && libExports$1.isStatement(body) ? lastStatement(body) : s;
}
const PRINTER_METHODS = ["printAndIndentOnComments", "word", "space", "tokenChar", "print", "newline", "indent", "dedent", "endsWith"];
function patchPrintBlock(printer) {
  const proto = Object.getPrototypeOf(printer);
  if (!proto || proto.__obPrintBlockPatched || typeof proto.printBlock !== "function") return;
  const original = proto.printBlock;
  proto.printBlock = function(body) {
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
function ifStatement(node) {
  this.word("if");
  this.space();
  this.tokenChar(40);
  this.print(node.test);
  this.tokenChar(41);
  this.space();
  const needsBlock = !!node.alternate && libExports$1.isIfStatement(lastStatement(node.consequent));
  const ownLine = !needsBlock && isCompound(node.consequent);
  if (needsBlock) {
    this.tokenChar(123);
    this.newline();
    this.indent();
  }
  if (ownLine) {
    this.newline();
    this.indent();
  }
  this.printAndIndentOnComments(node.consequent);
  if (ownLine) this.dedent();
  if (needsBlock) {
    this.dedent();
    this.newline();
    this.tokenChar(125);
  }
  if (node.alternate) {
    if (ownLine) this.newline();
    else this.space();
    this.word("else");
    this.space();
    const altOwnLine = isCompound(node.alternate) && !libExports$1.isIfStatement(node.alternate);
    if (altOwnLine) {
      this.newline();
      this.indent();
    }
    this.printAndIndentOnComments(node.alternate);
    if (altOwnLine) this.dedent();
  }
}
(() => {
  const infos = nodesExports.generatorInfosMap;
  const ifInfo = infos?.get("IfStatement");
  if (!infos || !ifInfo || typeof ifInfo[0] !== "function") return false;
  if (ifInfo[0].__obNestedBody) return true;
  const originalIf = ifInfo[0];
  const patchedIf = function(node, parent) {
    if (!PRINTER_METHODS.every((m) => typeof this[m] === "function")) return originalIf.call(this, node, parent);
    return ifStatement.call(this, node);
  };
  patchedIf.__obNestedBody = true;
  ifInfo[0] = patchedIf;
  for (const type of ["ForStatement", "WhileStatement", "ForInStatement", "ForOfStatement", "WithStatement"]) {
    const info = infos.get(type);
    if (!info || typeof info[0] !== "function") continue;
    const original = info[0];
    info[0] = function(node, parent) {
      patchPrintBlock(this);
      return original.call(this, node, parent);
    };
  }
  return true;
})();
const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;
const generate$1 = typeof _generate === "function" ? _generate : _generate.default;
function rec(node, original, replaced) {
  return {
    line: node.loc?.start.line ?? 0,
    column: node.loc?.start.column ?? 0,
    original,
    replaced,
    source: "ast-transform"
  };
}
function canonical(binding, written) {
  const seen2 = /* @__PURE__ */ new Set();
  let b = binding;
  while (b && !seen2.has(b)) {
    seen2.add(b);
    if (written?.has(b.identifier.name)) return void 0;
    if (!b.constant || !b.path.isVariableDeclarator()) return b;
    const init = b.path.node.init;
    if (!libExports$1.isIdentifier(init)) return b;
    const next = b.path.scope.getBinding(init.name);
    if (!next) return b;
    b = next;
  }
  return b;
}
function literalArgs(call) {
  const out = [];
  for (const a of call.arguments) {
    if (libExports$1.isStringLiteral(a) || libExports$1.isNumericLiteral(a) || libExports$1.isBooleanLiteral(a)) out.push(a.value);
    else if (libExports$1.isNullLiteral(a)) out.push(null);
    else if (libExports$1.isUnaryExpression(a, { operator: "-" }) && libExports$1.isNumericLiteral(a.argument)) out.push(-a.argument.value);
    else return null;
  }
  return out;
}
function outerNameOf(q) {
  let name = q.node.callee.name;
  const seen2 = /* @__PURE__ */ new Set();
  for (let ib = q.scope.getBinding(name); ib; ib = q.scope.getBinding(name)) {
    if (seen2.has(name) || !ib.constant || !ib.path.isVariableDeclarator()) return "";
    seen2.add(name);
    const init = ib.path.node.init;
    if (!libExports$1.isIdentifier(init)) return "";
    name = init.name;
  }
  return name;
}
function eachEval(ast, visit) {
  traverse(ast, {
    CallExpression(p) {
      const n = p.node;
      if (!libExports$1.isIdentifier(n.callee, { name: "eval" }) || p.scope.getBinding("eval")) return;
      if (n.arguments.length !== 1 || !libExports$1.isStringLiteral(n.arguments[0])) return;
      const code = n.arguments[0].value;
      let inner;
      try {
        inner = parseCode(code);
      } catch {
        return;
      }
      visit(p, code, inner);
    }
  });
}
function topLevelName(b, written) {
  return b && b.scope.path.isProgram() && stableFunction(b, written) ? b.identifier.name : null;
}
function stableFunction(b, written) {
  if (written.has(b.identifier.name)) return false;
  const node = b.path.node;
  const fn = libExports$1.isFunctionDeclaration(node) ? node : libExports$1.isVariableDeclarator(node) && (libExports$1.isFunctionExpression(node.init) || libExports$1.isArrowFunctionExpression(node.init)) ? node.init : null;
  if (!fn) return false;
  return b.constantViolations.every((v) => !!v.findParent((x) => x.node === fn));
}
function rewritesOwnScope(inner) {
  let found = false;
  traverse(inner, {
    CallExpression(q) {
      if (libExports$1.isIdentifier(q.node.callee, { name: "eval" }) && !q.scope.getBinding("eval")) {
        found = true;
        q.stop();
      }
    },
    WithStatement(q) {
      found = true;
      q.stop();
    }
  });
  return found;
}
function evalWrittenNames(ast) {
  const out = /* @__PURE__ */ new Set();
  eachEval(ast, (_p, _code, inner) => {
    traverse(inner, {
      Program(q) {
        for (const [name, b] of Object.entries(q.scope.bindings)) if (b.kind === "var" || b.kind === "hoisted") out.add(name);
      },
      "AssignmentExpression|UpdateExpression"(q) {
        const target = q.isAssignmentExpression() ? q.node.left : q.node.argument;
        for (const name of Object.keys(libExports$1.getBindingIdentifiers(target))) {
          const b = q.scope.getBinding(name);
          if (!b || b.scope.path.isProgram()) out.add(name);
        }
      }
    });
  });
  return out;
}
function readsOnlyFrozenState(b) {
  const node = b.path.node;
  const fn = libExports$1.isFunctionDeclaration(node) ? node : libExports$1.isVariableDeclarator(node) ? node.init : null;
  if (!fn || !libExports$1.isFunction(fn)) return false;
  const fnPath = libExports$1.isFunctionDeclaration(node) ? b.path : b.path.get("init");
  const deps = /* @__PURE__ */ new Set();
  let ok = true;
  fnPath.traverse({
    ReferencedIdentifier(q) {
      const d = q.scope.getBinding(q.node.name);
      if (!d || d === b) return;
      if (d.path.findParent((x) => x.node === fn) || d.path.node === fn) return;
      deps.add(d);
    }
  });
  const readOnly = (r) => {
    const m = r.parentPath;
    if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
    const up = m.parentPath;
    if (up?.isAssignmentExpression() && up.node.left === m.node) return false;
    if (up?.isUpdateExpression() || up?.isUnaryExpression({ operator: "delete" })) return false;
    if (up?.isCallExpression() && up.node.callee === m.node) return false;
    return true;
  };
  for (const d of deps) {
    if (!d.constant || !d.path.isVariableDeclarator()) {
      ok = false;
      break;
    }
    if (!d.referencePaths.every(readOnly)) {
      ok = false;
      break;
    }
  }
  return ok;
}
function cacheProvenRoots(ast) {
  const out = /* @__PURE__ */ new Set();
  traverse(ast, {
    Function(fp) {
      const a = fp.parentPath;
      if (!a?.isAssignmentExpression({ operator: "=" }) || !libExports$1.isIdentifier(a.node.left)) return;
      const root = a.scope.getBinding(a.node.left.name);
      if (!root || out.has(root.path.node)) return;
      try {
        const feats = applyPrivateCache(fp, analyzeFunctionFeatures(fp));
        if ((feats.privateCaches ?? []).some((x) => x.ok)) out.add(root.path.node);
      } catch {
      }
    }
  });
  return out;
}
function listEvalDecoderCalls(ast) {
  const out = /* @__PURE__ */ new Map();
  const written = evalWrittenNames(ast);
  eachEval(ast, (p, _code, inner) => {
    if (rewritesOwnScope(inner)) return;
    traverse(inner, {
      CallExpression(q) {
        if (!libExports$1.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        const name = args ? outerNameOf(q) : "";
        if (!args || !name) return;
        const fn = topLevelName(canonical(p.scope.getBinding(name), written), written);
        if (!fn) return;
        const expr = fn + "(" + args.map((x) => JSON.stringify(x)).join(", ") + ")";
        out.set(expr, { fn, args, expr });
      }
    });
  });
  return [...out.values()];
}
const END = "*/";
function annotateEvalStrings(ast, candidates, extra = []) {
  const ids = /* @__PURE__ */ new Map();
  const idOf = (b) => {
    const k = b.path.node;
    let i = ids.get(k);
    if (i === void 0) {
      i = ids.size;
      ids.set(k, i);
    }
    return i;
  };
  const known = /* @__PURE__ */ new Map();
  const conflict = /* @__PURE__ */ new Set();
  for (const c of candidates) {
    const hits = findCallPathsAt(ast, c.position);
    if (hits.length !== 1) continue;
    const call = hits[0].path.node;
    if (!libExports$1.isIdentifier(call.callee)) continue;
    const b = canonical(hits[0].path.scope.getBinding(call.callee.name));
    const args = literalArgs(call);
    if (!b || !args) continue;
    const key = idOf(b) + "|" + JSON.stringify(args);
    if (known.has(key) && known.get(key) !== c.value) conflict.add(key);
    known.set(key, c.value);
  }
  const extraByKey = /* @__PURE__ */ new Map();
  for (const e of extra) extraByKey.set(e.fn + "|" + JSON.stringify(e.args), e);
  const written = evalWrittenNames(ast);
  const cacheRoots = extra.some((e) => e.source === "cache") ? cacheProvenRoots(ast) : /* @__PURE__ */ new Set();
  const out = [];
  eachEval(ast, (p, code, inner) => {
    let decoded = 0;
    let kept = 0;
    const by = { verified: 0, cache: 0, sandbox: 0 };
    const dynamic = rewritesOwnScope(inner);
    traverse(inner, {
      CallExpression(q) {
        if (!libExports$1.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        if (!args) return;
        const name = dynamic ? "" : outerNameOf(q);
        if (!name) {
          kept++;
          return;
        }
        const c = canonical(p.scope.getBinding(name), written);
        const outer = c && stableFunction(c, written) ? c : void 0;
        const key = outer && ids.has(outer.path.node) ? ids.get(outer.path.node) + "|" + JSON.stringify(args) : null;
        let v;
        if (key && known.has(key) && !conflict.has(key)) {
          v = known.get(key);
          by.verified++;
        } else {
          const fn = topLevelName(outer, written);
          const e = fn ? extraByKey.get(fn + "|" + JSON.stringify(args)) : void 0;
          if (e && (e.source !== "cache" || cacheRoots.has(outer.path.node) || readsOnlyFrozenState(outer))) {
            v = e.value;
            by[e.source]++;
          }
        }
        if (v === void 0) {
          kept++;
          return;
        }
        q.replaceWith(libExports$1.valueToNode(v));
        decoded++;
      }
    });
    if (decoded === 0 && kept === 0) return;
    const body = generate$1(inner, { comments: false }).code.split(END).join("*\\/");
    const from = [by.verified ? "同组已验证 " + by.verified : "", by.cache ? "页面缓存 " + by.cache : "", by.sandbox ? "沙箱 " + by.sandbox : ""].filter(Boolean).join("、");
    const head = " eval 执行的代码（还原 " + decoded + " 处解码调用" + (from ? "：" + from : "") + (kept ? "；" + kept + " 处没有证据保留原样" : "") + "）：";
    out.push({ start: p.node.start, code, comment: head + "\n" + body.split("\n").map((l) => "   " + l).join("\n") + "\n", decoded, kept });
  });
  return out;
}
function attachEvalAnnotations(ast, notes) {
  if (notes.length === 0) return 0;
  const byCode = /* @__PURE__ */ new Map();
  for (const a of notes) {
    if (!byCode.has(a.code)) byCode.set(a.code, []);
    byCode.get(a.code).push(a);
  }
  let attached = 0;
  traverse(ast, {
    CallExpression(p) {
      const n = p.node;
      if (!libExports$1.isIdentifier(n.callee, { name: "eval" }) || n.arguments.length !== 1 || !libExports$1.isStringLiteral(n.arguments[0])) return;
      const list = byCode.get(n.arguments[0].value);
      if (!list || list.length === 0) return;
      const note = list.shift();
      let near = p.findParent((x) => x.isVariableDeclarator() || x.isStatement());
      if (near?.isVariableDeclarator() && near.parent.declarations.length === 1) near = near.parentPath;
      const host = (near ?? p).node;
      libExports$1.addComment(host, "trailing", note.comment, false);
      attached++;
    }
  });
  return attached;
}
const literalCache = /* @__PURE__ */ new Map();
function evalStringInfo(code) {
  const hit = literalCache.get(code);
  if (hit) return hit;
  const out = { unknown: false, names: /* @__PURE__ */ new Set() };
  try {
    const ast = parseCode(code);
    libExports$1.traverseFast(ast, (n) => {
      if (libExports$1.isWithStatement(n)) out.unknown = true;
      else if (libExports$1.isCallExpression(n) && libExports$1.isIdentifier(n.callee, { name: "eval" })) out.unknown = true;
      else if (libExports$1.isIdentifier(n)) out.names.add(n.name);
    });
  } catch {
    out.unknown = true;
  }
  if (literalCache.size > 500) literalCache.clear();
  literalCache.set(code, out);
  return out;
}
function isDirectEvalCall(n) {
  return libExports$1.isCallExpression(n) && libExports$1.isIdentifier(n.callee, { name: "eval" });
}
const nodeCache = /* @__PURE__ */ new WeakMap();
function evalScopeInfo(node) {
  const hit = nodeCache.get(node);
  if (hit) return hit;
  const out = { unknown: false, names: /* @__PURE__ */ new Set() };
  libExports$1.traverseFast(node, (n) => {
    if (out.unknown) return;
    if (libExports$1.isWithStatement(n)) {
      out.unknown = true;
      return;
    }
    if (!isDirectEvalCall(n)) return;
    const arg = n.arguments[0];
    if (n.arguments.length !== 1 || !libExports$1.isStringLiteral(arg)) {
      out.unknown = true;
      return;
    }
    const info = evalStringInfo(arg.value);
    if (info.unknown) {
      out.unknown = true;
      return;
    }
    for (const x of info.names) out.names.add(x);
  });
  nodeCache.set(node, out);
  return out;
}
const BROWSER_HEADERS = /* @__PURE__ */ new Set([
  "cookie",
  "user-agent",
  "accept",
  "accept-language",
  "accept-encoding",
  "referer",
  "origin",
  "host",
  "connection",
  "content-length",
  "cache-control",
  "pragma",
  "priority",
  "upgrade-insecure-requests",
  "dnt",
  "te"
]);
const MAX_FIELDS = 500;
const RAW_BODY = "(正文)";
function extractWireFields(req) {
  const out = [];
  const add = (where, path, field, value) => {
    if (out.length >= MAX_FIELDS) return;
    if (typeof value === "number" && Number.isFinite(value)) value = String(value);
    if (typeof value !== "string") return;
    out.push({ where, path, field, value });
  };
  const kept = (req.headers ?? []).filter((h) => {
    const n = h.name.toLowerCase();
    return !(n.startsWith(":") || n.startsWith("sec-") || BROWSER_HEADERS.has(n));
  });
  const combined = /* @__PURE__ */ new Map();
  for (const h of kept) {
    const n = h.name.toLowerCase();
    combined.set(n, [...combined.get(n) ?? [], h.value]);
  }
  for (const h of kept) {
    const n = h.name.toLowerCase();
    add("header", n, h.name, combined.get(n).join(", "));
  }
  let query = req.queryString;
  if (!query) {
    try {
      const sp = new URL(req.url).searchParams;
      const q = [];
      sp.forEach((value, name) => {
        q.push({ name, value });
      });
      query = q;
    } catch {
      query = [];
    }
  }
  for (const q of query) add("query", q.name, q.name, q.value);
  const pd = req.postData;
  const text = pd?.text;
  if (typeof text === "string" && text.length > 0) {
    add("raw-body", RAW_BODY, RAW_BODY, text);
    let json = void 0;
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        json = JSON.parse(trimmed);
      } catch {
      }
    }
    if (json !== void 0) {
      const walk = (v, path, field, depth) => {
        if (depth > 6 || out.length >= MAX_FIELDS) return;
        if (Array.isArray(v)) v.forEach((x, i) => walk(x, path + "[" + i + "]", field, depth + 1));
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? path + "." + k : k, k, depth + 1);
        else if (path) add("body", path, field, v);
      };
      walk(json, "", "", 0);
    } else if (/x-www-form-urlencoded/i.test(pd?.mimeType ?? "") || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(trimmed)) {
      try {
        new URLSearchParams(trimmed).forEach((v, k) => add("form", k, k, v));
      } catch {
      }
    }
  }
  return out;
}
function requestLabel(req) {
  let path = req.url;
  try {
    path = new URL(req.url).pathname;
  } catch {
  }
  return req.method.toUpperCase() + " " + path;
}
const STOP_VALUES = /* @__PURE__ */ new Set(["undefined", "null", "true", "false", "object", "function", "string", "number", "NaN", "Infinity", "[object Object]"]);
function informative(v) {
  if (v.length < 6 || STOP_VALUES.has(v)) return false;
  if (/^(.)\1*$/.test(v)) return false;
  if (/^\d+$/.test(v) && v.length < 10) return false;
  if (new Set(v).size < 4) return false;
  return true;
}
const fnScope = (s) => s.getFunctionParent() ?? s.getProgramParent();
function innermostAt(ast, pos) {
  const line = pos.lineNumber + 1;
  const col = pos.columnNumber;
  const inside = (n) => {
    const l = n.loc;
    if (!l) return false;
    const afterStart = line > l.start.line || line === l.start.line && col >= l.start.column;
    const beforeEnd = line < l.end.line || line === l.end.line && col < l.end.column;
    return afterStart && beforeEnd;
  };
  let best = null;
  traverse(ast, {
    enter(p) {
      if (!inside(p.node)) {
        p.skip();
        return;
      }
      best = p;
    }
  });
  return best;
}
function resolvePauseBindings(ast, pos, values) {
  const at = innermostAt(ast, pos);
  if (!at) return [];
  const here = fnScope(at.scope);
  const seen2 = /* @__PURE__ */ new Set();
  const out = [];
  for (const v of values) {
    if (seen2.has(v.name)) continue;
    seen2.add(v.name);
    if (v.scope === "global" || v.scope === "script" || v.scope === "with") continue;
    const b = at.scope.getBinding(v.name);
    if (!b || typeof b.identifier.start !== "number") continue;
    const own = fnScope(b.scope);
    if (v.scope === "closure" ? own === here : own !== here) continue;
    out.push({ ...v, declStart: b.identifier.start });
  }
  return out;
}
const MIN_PART = 16;
function matchPauseValues(pauseId, values, request, fields) {
  const out = [];
  const top = /* @__PURE__ */ new Map();
  for (const f of fields) if ((f.where === "body" || f.where === "form") && f.path === f.field) top.set(f.field, f.value);
  for (const v of values) {
    if (v.fields) {
      const entries = Object.entries(v.fields);
      if (top.size > 0 && entries.length >= 2 && entries.every(([k, x]) => top.get(k) === x) && entries.some(([, x]) => informative(x))) {
        out.push({ declStart: v.declStart, original: v.name, where: "raw-body", path: RAW_BODY, field: RAW_BODY, request, match: "object-fields", length: entries.length, pauseId });
      }
      continue;
    }
    if (!informative(v.value)) continue;
    for (const f of fields) {
      let match = null;
      if (!v.truncated && f.value === v.value) match = "exact";
      else if (v.value.length >= MIN_PART && f.value.length > v.value.length && f.value.includes(v.value)) match = "value-in-field";
      else if (!v.truncated && f.value.length >= MIN_PART && informative(f.value) && v.value.length > f.value.length && v.value.includes(f.value)) match = "field-in-value";
      else if (v.truncated && v.value.length >= MIN_PART && f.value.startsWith(v.value)) match = "value-in-field";
      if (!match) continue;
      out.push({ declStart: v.declStart, original: v.name, where: f.where, path: f.path, field: f.field, request, match, length: f.value.length, pauseId });
    }
  }
  return out;
}
const WHERE_LABEL = { body: "正文字段", form: "表单字段", query: "查询参数", header: "请求头", "raw-body": "整段正文" };
const fieldKey = (e) => e.request + "|" + e.where + "|" + e.path;
const fieldText = (e) => e.request + " 的" + WHERE_LABEL[e.where] + (e.where === "raw-body" ? "" : " " + e.path);
function readingName(e) {
  if (e.where === "raw-body") return "requestBody";
  const parts = e.field.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  if (parts.length === 0) return "";
  let s = parts.map((p, i) => i === 0 ? /^[A-Z0-9]+$/.test(p) ? p.toLowerCase() : p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1)).join("");
  if (/^\d/.test(s)) s = "_" + s;
  if (!libExports$1.isValidIdentifier(s, true) || ["arguments", "eval", "undefined", "NaN", "Infinity"].includes(s)) s = s + "_";
  return libExports$1.isValidIdentifier(s, true) ? s : "";
}
function planSemanticNames(evidence, structural = []) {
  const byBinding = /* @__PURE__ */ new Map();
  for (const e of evidence) {
    if (!byBinding.has(e.declStart)) byBinding.set(e.declStart, []);
    byBinding.get(e.declStart).push(e);
  }
  const out = [];
  for (const [declStart, list] of [...byBinding].sort((a, b) => a[0] - b[0])) {
    const exact = /* @__PURE__ */ new Map();
    const partial = /* @__PURE__ */ new Map();
    for (const e of list) {
      const m = e.match === "exact" || e.match === "object-fields" ? exact : partial;
      if (!m.has(fieldKey(e))) m.set(fieldKey(e), []);
      m.get(fieldKey(e)).push(e);
    }
    const pauses = (es) => new Set(es.map((e) => e.pauseId)).size;
    const original = list[0].original;
    const exactKeys = [...exact.keys()];
    const places = new Set(exactKeys.map((k) => {
      const e = exact.get(k)[0];
      return e.where + "|" + e.path;
    }));
    const name = exactKeys.length > 0 && places.size === 1 ? readingName(exact.get(exactKeys[0])[0]) : "";
    if (name) {
      out.push({ declStart, original, status: "named", name, facts: exactKeys.map((k) => {
        const g = exact.get(k);
        const obj = g.find((e) => e.match === "object-fields");
        return obj ? "对象的 " + obj.length + " 个字段与 " + obj.request + " 的正文字段逐一相等（" + pauses(g) + " 次断点观测）" : "值等于 " + fieldText(g[0]) + "（" + g[0].length + " 字符，" + pauses(g) + " 次断点观测）";
      }) });
    } else if (exactKeys.length > 0) {
      out.push({ declStart, original, status: "conflict", name: null, facts: exactKeys.map((k) => "值等于 " + fieldText(exact.get(k)[0])) });
    } else {
      const groups = [...partial.values()];
      const inField = new Set(groups.filter((g) => g[0].where !== "raw-body").map((g) => g[0].request));
      out.push({
        declStart,
        original,
        status: "speculative",
        name: null,
        facts: groups.filter((g) => !(g[0].where === "raw-body" && inField.has(g[0].request))).map((g) => (g[0].match === "value-in-field" ? "值出现在 " : "值包含 ") + fieldText(g[0]) + "（" + pauses(g) + " 次断点观测）")
      });
    }
  }
  const have = new Set(out.map((x) => x.declStart));
  for (const st of structural) {
    if (have.has(st.declStart)) continue;
    have.add(st.declStart);
    out.push({ declStart: st.declStart, original: st.original, status: "structural", name: st.name, facts: st.facts });
  }
  out.sort((a, b) => a.declStart - b.declStart);
  return out;
}
function meaningfulKey(k) {
  if (k.length < 2 || /^_0x/i.test(k) || /^\d/.test(k)) return false;
  if (/^[A-Za-z]{5}$/.test(k) && (k.replace(/[^A-Z]/g, "").length >= 2 || /^[a-z]/.test(k) && /[A-Z]/.test(k))) return false;
  return true;
}
function propKey(n) {
  const key = libExports$1.isObjectProperty(n) ? n.key : n.property;
  if (!n.computed && libExports$1.isIdentifier(key)) return key.name;
  if (libExports$1.isStringLiteral(key)) return key.value;
  return null;
}
function roleKey(r) {
  const parent = r.parentPath;
  if (!parent) return null;
  if (parent.isObjectProperty() && parent.node.value === r.node) {
    const obj = parent.parentPath;
    if (obj?.isObjectExpression() && obj.node.properties.some((q) => libExports$1.isObjectMethod(q) || libExports$1.isObjectProperty(q) && libExports$1.isFunction(q.value))) return null;
    return propKey(parent.node);
  }
  if (parent.isAssignmentExpression({ operator: "=" }) && parent.node.right === r.node && libExports$1.isMemberExpression(parent.node.left)) return propKey(parent.node.left);
  return null;
}
function structuralNamesAt(ast, pos) {
  const at = innermostAt(ast, pos);
  const fn = at ? at.isFunction() ? at : at.getFunctionParent() : null;
  if (!fn) return [];
  const found = /* @__PURE__ */ new Map();
  fn.traverse({
    Function(q) {
      q.skip();
    },
    Identifier(q) {
      if (!q.isReferencedIdentifier()) return;
      const k = roleKey(q);
      if (!k || !meaningfulKey(k)) return;
      const b = q.scope.getBinding(q.node.name);
      if (b && typeof b.identifier.start === "number" && !found.has(b)) found.set(b, k);
    }
  });
  const out = [];
  for (const [b, k] of found) {
    if (b.kind === "module" || libExports$1.isFunctionDeclaration(b.path.node)) continue;
    const keys = /* @__PURE__ */ new Set();
    for (const r of b.referencePaths) {
      const rk = roleKey(r);
      if (rk && meaningfulKey(rk)) keys.add(rk);
    }
    const names = new Set([...keys].map((x) => readingName({ where: "body", field: x })).filter(Boolean));
    if (names.size !== 1) continue;
    const name = [...names][0];
    out.push({
      declStart: b.identifier.start,
      original: b.identifier.name,
      name,
      facts: ["作为对象字段 " + [...keys].join(" / ") + " 的值（断点处没有观测到它随请求发出，未经请求核对）"]
    });
  }
  return out.sort((a, b) => a.declStart - b.declStart);
}
function pausedFunctionRange(ast, pos) {
  const at = innermostAt(ast, pos);
  const fn = at ? at.isFunction() ? at : at.getFunctionParent() : null;
  if (!fn || typeof fn.node.start !== "number" || typeof fn.node.end !== "number") return null;
  const nested = [];
  fn.traverse({
    Function(q) {
      const n = q.node;
      if (typeof n.start === "number" && typeof n.end === "number") {
        let start = n.start;
        if (q.isFunctionDeclaration() && n.loc) {
          const prev = q.getPrevSibling();
          const block = q.parentPath;
          const ownsLine = prev.node ? !!prev.node.loc && prev.node.loc.end.line < n.loc.start.line : !!block?.node.loc && block.node.loc.start.line < n.loc.start.line;
          if (ownsLine) start = n.start - n.loc.start.column;
        }
        nested.push([start, n.end]);
      }
      q.skip();
    }
  });
  return { start: fn.node.start, end: fn.node.end, nested };
}
const NOTE_MARK = "OBSN:";
const NOTE_RE = /\s?\/\*OBSN:(\d+)\*\//g;
function moveNotesToLineEndMapped(code, notes) {
  const out = moveNotesToLineEnd(code, notes);
  if (out === code) return { code, mapOffset: (o) => o };
  const oldLines = code.split("\n");
  const newLines = out.split("\n");
  const oldStarts = [];
  const newStarts = [];
  let a = 0, b = 0;
  for (let i = 0; i < oldLines.length; i++) {
    oldStarts.push(a);
    newStarts.push(b);
    a += oldLines[i].length + 1;
    b += (newLines[i] ?? "").length + 1;
  }
  const edits = /* @__PURE__ */ new Map();
  for (let i = 0; i < oldLines.length; i++) {
    const line = oldLines[i];
    if (!line.includes("/*" + NOTE_MARK)) continue;
    const rest = line.slice(line.lastIndexOf("/*" + NOTE_MARK));
    const tail = rest.slice(rest.indexOf("*/") + 2);
    const unsafe = line.includes("`") || tail.lastIndexOf("/*") > tail.lastIndexOf("*/");
    const list = [];
    for (const m of line.matchAll(NOTE_RE)) {
      const repl = unsafe ? " /* " + (notes[Number(m[1])] ?? "").replace(/\*\//g, "*\\/") + " */" : "";
      list.push([m.index ?? 0, m[0].length, repl.length]);
    }
    edits.set(i, list);
  }
  const mapOffset = (o) => {
    let lo = 0, hi = oldStarts.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (oldStarts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    const col = o - oldStarts[lo];
    let shift = 0;
    for (const [c, oldLen, newLen] of edits.get(lo) ?? []) {
      if (c + oldLen <= col) shift += newLen - oldLen;
      else if (c < col) shift += c - col;
    }
    return newStarts[lo] + Math.min(col + shift, (newLines[lo] ?? "").length);
  };
  return { code: out, mapOffset };
}
function moveNotesToLineEnd(code, notes) {
  if (notes.length === 0 || !code.includes("/*" + NOTE_MARK)) return code;
  return code.split("\n").map((line) => {
    if (!line.includes("/*" + NOTE_MARK)) return line;
    const ids = [];
    for (const m of line.matchAll(NOTE_RE)) ids.push(Number(m[1]));
    const rest = line.slice(line.lastIndexOf("/*" + NOTE_MARK));
    const tail = rest.slice(rest.indexOf("*/") + 2);
    const unsafe = line.includes("`") || tail.lastIndexOf("/*") > tail.lastIndexOf("*/");
    if (unsafe) return line.replace(NOTE_RE, (_m, k) => " /* " + (notes[Number(k)] ?? "").replace(/\*\//g, "*\\/") + " */");
    const text = ids.map((k) => notes[k]).filter(Boolean).join("；").replace(/[\r\n\u2028\u2029]/g, " ");
    return line.replace(NOTE_RE, "").replace(/\s+$/, "") + " // " + text;
  }).join("\n");
}
function evalBlocks(scopePath, name, newName) {
  const info = evalScopeInfo(scopePath.node);
  return info.unknown || info.names.has(name) || !!newName && info.names.has(newName);
}
function applySemanticNames(ast, plan, toOriginal) {
  if (plan.length === 0) return [];
  const want = /* @__PURE__ */ new Map();
  for (const p of plan) want.set(p.declStart, p);
  const found = /* @__PURE__ */ new Map();
  const used = /* @__PURE__ */ new Set();
  traverse(ast, {
    // 只有变量引用与声明会与新名字冲突；对象的键、成员属性名（{ trace: x }、a.body）不会
    Identifier(p) {
      if (p.isReferencedIdentifier() || p.isBindingIdentifier()) used.add(p.node.name);
    },
    Scope(p) {
      for (const b of Object.values(p.scope.bindings)) {
        const s = b.identifier.start;
        if (typeof s !== "number") continue;
        const o = toOriginal(s);
        if (o.exact && want.has(o.offset) && !found.has(o.offset)) found.set(o.offset, b);
      }
    }
  });
  const out = [];
  for (const item of plan) {
    const b = found.get(item.declStart);
    if (!b) {
      out.push({ item, renamedTo: null, reason: "还原视图里找不到这个声明", derivedStart: null });
      continue;
    }
    const derivedStart = b.identifier.start ?? null;
    let renamedTo = null;
    let reason;
    if ((item.status === "named" || item.status === "structural") && item.name) {
      if (b.scope.path.isProgram()) reason = "脚本顶层变量是全局属性，改名会影响按名字引用它的其他代码";
      else if (b.identifier.name !== item.original) reason = "还原视图里这个声明已不是原名";
      else if (evalBlocks(b.scope.path, item.original, item.name)) reason = "作用域里有 eval 或 with，可能按名字引用它";
      else {
        let n = item.name;
        for (let i = 2; used.has(n); i++) n = item.name + i;
        used.add(n);
        b.scope.rename(item.original, n);
        renamedTo = n;
      }
    }
    const head = item.status === "named" ? renamedTo ? "原名 " + item.original + "：" : "阅读名 " + item.name + "（未改名：" + reason + "）：" : item.status === "structural" ? renamedTo ? "原名 " + item.original + "，" + (item.basis ?? "推测（按代码结构）") + "：" : "推测阅读名 " + item.name + "（未改名：" + reason + "）：" : item.status === "conflict" ? "不改名，" : "推测，不改名：";
    const note = head + item.facts.join("；");
    libExports$1.addComment(b.identifier, "trailing", NOTE_MARK + out.length, false);
    out.push({ item, renamedTo, reason, derivedStart, note });
  }
  return out;
}
const generate = typeof _generate === "function" ? _generate : _generate.default;
{
  const infos = nodesExports.generatorInfosMap;
  const seq = infos?.get("SequenceExpression");
  if (seq && typeof seq[0] === "function") {
    const original = seq[0];
    seq[0] = function(node, parent) {
      const inForHead = !!parent && (parent.type === "ForStatement" || parent.type === "ForInStatement" || parent.type === "ForOfStatement");
      const thisIdiom = node.expressions?.length === 2 && node.expressions[0].type === "NumericLiteral";
      if (inForHead || thisIdiom || !node.expressions || node.expressions.length < 2 || typeof this.printList !== "function") return original.call(this, node, parent);
      this.printList(node.expressions, false, false, true, function(occurrenceCount, last) {
        this.tokenChar(44, occurrenceCount);
        if (!last) this.newline(1);
      });
    };
  }
}
function generateCode(ast, options = {}) {
  const { comments = true, indent = "  " } = options;
  const result = generate(ast, {
    comments,
    jsescOption: { minimal: true },
    retainLines: false,
    compact: false
  });
  return result.code;
}
function lineStartOffsets(text) {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue;
    if (c === 10 || c === 13 || c === 8232 || c === 8233) out.push(i + 1);
  }
  return out;
}
function generateCodeWithLineOrigins(ast, input, options = {}) {
  const { comments = true, indent = "  " } = options;
  const result = generate(ast, {
    comments,
    jsescOption: { minimal: true },
    retainLines: false,
    compact: false,
    sourceMaps: true,
    sourceFileName: "input.js"
  });
  const code = result.code;
  const starts = lineStartOffsets(input);
  const lineCount = lineStartOffsets(code).length;
  const lineOrigins = new Array(lineCount).fill(-1);
  const genStarts = lineStartOffsets(code);
  const raw = result.rawMappings ?? [];
  const positions = new Int32Array(raw.length * 2);
  let n = 0;
  let lastGen = -1;
  for (const m of raw) {
    const gi = m.generated.line - 1;
    if (gi < 0 || gi >= lineCount || !m.original) continue;
    const base = starts[m.original.line - 1];
    if (base === void 0) continue;
    const inputOffset = base + m.original.column;
    if (lineOrigins[gi] === -1) lineOrigins[gi] = inputOffset;
    const gen = genStarts[gi] + m.generated.column;
    if (gen === lastGen) continue;
    lastGen = gen;
    positions[n++] = gen;
    positions[n++] = inputOffset;
  }
  return { code, lineOrigins, positions: positions.slice(0, n) };
}
const OBSERVED_MIN_PAUSES = 1;
function recordFieldObservations(acc, pause, values) {
  for (const v of values) {
    if (!v.fields) continue;
    for (const [field, value] of Object.entries(v.fields)) {
      const kind = v.fieldKinds?.[field] ?? "string";
      const k = v.declStart + "|" + field;
      const e = acc.get(k);
      if (!e) acc.set(k, { declStart: v.declStart, field, value, kind, pauses: /* @__PURE__ */ new Set([pause]), conflict: false });
      else {
        if (e.value !== value || e.kind !== kind) e.conflict = true;
        e.pauses.add(pause);
      }
    }
  }
}
function usableFieldValue(value, kind) {
  if (kind === "string") return value.length > 0;
  if (kind === "boolean") return value === "true" || value === "false";
  return /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
}
function observedConstantFields(acc) {
  const out = [];
  for (const e of acc.values()) {
    if (e.conflict || e.pauses.size < OBSERVED_MIN_PAUSES) continue;
    if (!usableFieldValue(e.value, e.kind) || !e.field) continue;
    out.push({ declStart: e.declStart, field: e.field, value: e.value, kind: e.kind, pauses: e.pauses.size });
  }
  return out.sort((a, b) => a.declStart - b.declStart || a.field.localeCompare(b.field));
}
function fieldValueText(value, kind, max = 60) {
  if (kind !== "string") return value;
  return JSON.stringify(value.length > max ? value.slice(0, max) + "…" : value);
}
const __viteBrowserExternal = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.defineProperty({
  __proto__: null
}, Symbol.toStringTag, { value: "Module" }));
export {
  structuralNamesAt as A,
  listEvalDecoderCalls as B,
  extractWireFields as C,
  requestLabel as D,
  matchPauseValues as E,
  lineStartOffsets as F,
  planSemanticNames as G,
  observedConstantFields as H,
  recordFieldObservations as I,
  fieldValueText as J,
  analyzeCallDeterminism as K,
  isStaticValue as L,
  MAX_HELPER_DEPTH as M,
  rec as N,
  generateCode as O,
  computeScriptHash as P,
  literalTextOf as Q,
  libExports as R,
  isDirectEvalCall as S,
  evalStringInfo as T,
  annotateEvalStrings as U,
  attachEvalAnnotations as V,
  applySemanticNames as W,
  generateCodeWithLineOrigins as X,
  moveNotesToLineEndMapped as Y,
  analyzeFunctionFeatures as a,
  findCallPathsAt as b,
  resolveCalleeIdentity as c,
  resolveWrappedCall as d,
  hasConstMemberArgs as e,
  findFunctionPathsByEntry as f,
  getScriptAst as g,
  helperReportFor as h,
  callArgValues as i,
  checkArgValues as j,
  checkArg as k,
  replacementParentProblem as l,
  functionOfBinding as m,
  resolveFunctionName as n,
  isSelfReplacementOf as o,
  applyPrivateCache as p,
  cacheShapeRecipe as q,
  replacementOf as r,
  sha256 as s,
  traverse as t,
  generate$1 as u,
  validateCaptures as v,
  wrapperInnerCallOf as w,
  pausedFunctionRange as x,
  resolvePauseBindings as y,
  informative as z
};
