import { _ as _traverse, l as libExports, p as parseCode } from "./chunks/parser-DKIpJGbN.js";
import { m as analyzeCallDeterminism, n as isStaticValue, _ as _generate, o as generateCode, p as computeScriptHash, g as getScriptAst, b as findCallPathsAt, d as replacementParentProblem, q as literalTextOf, u as libExports$1, w as generateCodeWithLineOrigins } from "./chunks/__vite-browser-external-BxLh5z-B.js";
const traverse$3 = typeof _traverse === "function" ? _traverse : _traverse.default;
function detectDecoders(ast, code) {
  const decoders = [];
  const stringArrays = /* @__PURE__ */ new Map();
  for (const node of ast.program.body) {
    if (libExports.isVariableDeclaration(node) && node.declarations.length === 1) {
      const decl = node.declarations[0];
      if (libExports.isIdentifier(decl.id) && libExports.isArrayExpression(decl.init) && decl.init.elements.length >= 5 && decl.init.elements.every((e) => libExports.isStringLiteral(e))) {
        stringArrays.set(decl.id.name, {
          node,
          elements: decl.init.elements.map((e) => e.value)
        });
      }
    }
    if (libExports.isFunctionDeclaration(node) && node.id && node.body.body.length >= 1) {
      const lastStmt = node.body.body[node.body.body.length - 1];
      if (libExports.isReturnStatement(lastStmt) && libExports.isArrayExpression(lastStmt.argument) && lastStmt.argument.elements.length >= 5 && lastStmt.argument.elements.every((e) => libExports.isStringLiteral(e))) {
        stringArrays.set(node.id.name, {
          node,
          elements: lastStmt.argument.elements.map((e) => e.value)
        });
      }
    }
  }
  if (stringArrays.size === 0) return decoders;
  for (const [arrayName, arrayInfo] of stringArrays) {
    let rotateNode = null;
    let decoderNode = null;
    let decoderName = null;
    for (const node of ast.program.body) {
      if (node === arrayInfo.node) continue;
      if (libExports.isExpressionStatement(node) && libExports.isCallExpression(node.expression) && libExports.isFunctionExpression(node.expression.callee)) {
        const src = code.slice(node.start, node.end);
        if (src.includes("push") && src.includes("shift") && src.includes(arrayName)) {
          rotateNode = node;
          continue;
        }
      }
      if (libExports.isFunctionDeclaration(node) && node.id) {
        const src = code.slice(node.start, node.end);
        if (src.includes(arrayName) && node.params.length >= 1) {
          decoderNode = node;
          decoderName = node.id.name;
          break;
        }
      }
      if (libExports.isVariableDeclaration(node) && node.declarations.length === 1 && libExports.isIdentifier(node.declarations[0].id) && libExports.isFunctionExpression(node.declarations[0].init)) {
        const src = code.slice(node.start, node.end);
        if (src.includes(arrayName) && node.declarations[0].init.params.length >= 1) {
          decoderNode = node;
          decoderName = node.declarations[0].id.name;
          break;
        }
      }
    }
    if (!decoderName || !decoderNode) continue;
    const snippets = [];
    snippets.push(code.slice(arrayInfo.node.start, arrayInfo.node.end));
    if (rotateNode) snippets.push(code.slice(rotateNode.start, rotateNode.end));
    snippets.push(code.slice(decoderNode.start, decoderNode.end));
    const decoderSrc = code.slice(decoderNode.start, decoderNode.end);
    let algorithm = "unknown";
    if (decoderSrc.includes("atob") || decoderSrc.includes("charAt")) {
      algorithm = decoderSrc.includes("% 256") || decoderSrc.includes("charCodeAt") ? "rc4" : "base64";
    } else if (!decoderSrc.includes("atob") && !decoderSrc.includes("escape")) {
      algorithm = "none";
    }
    decoders.push({
      name: decoderName,
      arrayName,
      arrayNode: arrayInfo.node,
      rotateNode,
      decoderNode,
      decoderSource: snippets.join("\n"),
      algorithm
    });
  }
  return decoders;
}
async function buildDecoderMappings(decoder, ast, code, options) {
  const mappings = {};
  if (!options.sandboxEval) return mappings;
  const calls = /* @__PURE__ */ new Map();
  traverse$3(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      if (!libExports.isIdentifier(callee) || callee.name !== decoder.name) return;
      const args = path.node.arguments;
      const staticArgs = [];
      let allStatic = true;
      for (const arg of args) {
        if (libExports.isNumericLiteral(arg)) {
          staticArgs.push(arg.value);
        } else if (libExports.isStringLiteral(arg)) {
          staticArgs.push(arg.value);
        } else if (libExports.isUnaryExpression(arg, { operator: "-" }) && libExports.isNumericLiteral(arg.argument)) {
          staticArgs.push(-arg.argument.value);
        } else {
          allStatic = false;
          break;
        }
      }
      if (!allStatic || staticArgs.length === 0) return;
      const callText = code.slice(path.node.start, path.node.end);
      calls.set(callText, { args: staticArgs });
    }
  });
  if (calls.size === 0) return mappings;
  const entries = [...calls.entries()];
  const batchSize = 200;
  for (let i = 0; i < entries.length; i += batchSize) {
    const batch = entries.slice(i, i + batchSize);
    const evalLines = batch.map(([, { args }], idx) => {
      const argsStr = args.map((a) => typeof a === "string" ? JSON.stringify(a) : String(a)).join(",");
      return `try{__r[${idx}]=${decoder.name}(${argsStr})}catch(e){__r[${idx}]=null}`;
    });
    const evalCode = decoder.decoderSource + `
var __r=[];
` + evalLines.join(";\n") + `;
__r`;
    try {
      const results = await options.sandboxEval(evalCode);
      if (!Array.isArray(results)) continue;
      for (let j = 0; j < batch.length && j < results.length; j++) {
        const [callText] = batch[j];
        const val = results[j];
        if (typeof val === "string") {
          mappings[callText] = {
            callText,
            value: val,
            type: "string",
            confidence: "confirmed",
            source: "sandbox-eval"
          };
        } else if (typeof val === "number") {
          mappings[callText] = {
            callText,
            value: val,
            type: "number",
            confidence: "confirmed",
            source: "sandbox-eval"
          };
        }
      }
    } catch {
    }
  }
  return mappings;
}
const traverse$2 = typeof _traverse === "function" ? _traverse : _traverse.default;
function transformCalls(ast, code, decoders, mappings) {
  const transforms = [];
  let resolved = 0;
  let skipped = 0;
  traverse$2(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      if (!libExports.isIdentifier(callee)) return;
      const callText = code.slice(path.node.start, path.node.end);
      const mapping = mappings[callText];
      const isDecoderCall = decoders.some((d) => d.name === callee.name);
      if (!isDecoderCall && !mapping) return;
      if (isDecoderCall) {
        const result = analyzeCallDeterminism(path, decoders);
        if (!result.deterministic) {
          skipped++;
          return;
        }
      } else if (!path.node.arguments.every((a) => isStaticValue(a))) {
        return;
      }
      if (!mapping) {
        skipped++;
        return;
      }
      let replacement;
      switch (mapping.type) {
        case "string":
          replacement = libExports.stringLiteral(mapping.value);
          break;
        case "number":
          replacement = libExports.numericLiteral(mapping.value);
          break;
        case "boolean":
          replacement = libExports.booleanLiteral(mapping.value);
          break;
        default:
          skipped++;
          return;
      }
      const loc = path.node.loc?.start;
      transforms.push({
        line: loc?.line ?? 0,
        column: loc?.column ?? 0,
        original: callText,
        replaced: mapping.type === "string" ? JSON.stringify(mapping.value) : String(mapping.value),
        source: mapping.source
      });
      path.replaceWith(replacement);
      resolved++;
    }
  });
  return { transforms, resolved, skipped };
}
const traverse$1 = typeof _traverse === "function" ? _traverse : _traverse.default;
const RESERVED$1 = /* @__PURE__ */ new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield"
]);
const VALID_IDENT$1 = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
function transformComputedToStatic(ast) {
  const transforms = [];
  let count = 0;
  traverse$1(ast, {
    MemberExpression(path) {
      if (!path.node.computed) return;
      const prop = path.node.property;
      if (!libExports.isStringLiteral(prop)) return;
      if (!VALID_IDENT$1.test(prop.value)) return;
      if (RESERVED$1.has(prop.value)) return;
      const loc = path.node.loc?.start;
      transforms.push({
        line: loc?.line ?? 0,
        column: loc?.column ?? 0,
        original: `["${prop.value}"]`,
        replaced: `.${prop.value}`,
        source: "static-decoder"
      });
      path.node.computed = false;
      path.node.property = libExports.identifier(prop.value);
      count++;
    }
  });
  return { transforms, count };
}
function usesThis(node) {
  if (libExports.isThisExpression(node)) return true;
  for (const key of libExports.VISITOR_KEYS[node.type] || []) {
    const value = node[key];
    if (value === null || value === void 0) continue;
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === "object" && usesThis(child)) return true;
      }
    } else if (value && typeof value === "object") {
      if (usesThis(value)) return true;
    }
  }
  return false;
}
function inlineProxyFunctions(ast) {
  const transforms = [];
  let count = 0;
  const proxies = /* @__PURE__ */ new Map();
  function analyzeProxy(name, params, body) {
    if (body.body.length !== 1) return;
    const stmt = body.body[0];
    if (!libExports.isReturnStatement(stmt) || !stmt.argument) return;
    if (!params.every((p) => libExports.isIdentifier(p))) return;
    const paramNames = params.map((p) => p.name);
    const ret = stmt.argument;
    const hasThis = usesThis(body);
    if (libExports.isBinaryExpression(ret) || libExports.isLogicalExpression(ret)) {
      if (libExports.isIdentifier(ret.left) && libExports.isIdentifier(ret.right) && paramNames.includes(ret.left.name) && paramNames.includes(ret.right.name)) {
        if (hasThis) return;
        proxies.set(name, {
          type: libExports.isBinaryExpression(ret) ? "binary" : "logical",
          operator: ret.operator,
          paramCount: paramNames.length
        });
      }
      return;
    }
    if (libExports.isIdentifier(ret) && paramNames.length === 1 && ret.name === paramNames[0]) {
      if (hasThis) return;
      proxies.set(name, { type: "identity", paramCount: 1 });
      return;
    }
    if (libExports.isUnaryExpression(ret) && paramNames.length === 1 && libExports.isIdentifier(ret.argument) && ret.argument.name === paramNames[0]) {
      if (hasThis) return;
      proxies.set(name, { type: "unary", operator: ret.operator, paramCount: 1 });
      return;
    }
    if (libExports.isCallExpression(ret) && libExports.isIdentifier(ret.callee) && paramNames.includes(ret.callee.name)) {
      if (hasThis) return;
      proxies.set(name, { type: "call", paramCount: paramNames.length, usesThis: false });
      return;
    }
    if (libExports.isCallExpression(ret) && libExports.isMemberExpression(ret.callee)) {
      const argsValid = ret.arguments.every(
        (a) => libExports.isIdentifier(a) && paramNames.includes(a.name)
      );
      if (!argsValid) return;
      if (hasThis) return;
      proxies.set(name, {
        type: "member-call",
        paramCount: paramNames.length,
        targetIsMethod: true
        // 标记目标是方法调用
      });
      return;
    }
  }
  traverse$1(ast, {
    VariableDeclarator(path) {
      if (!libExports.isIdentifier(path.node.id)) return;
      const init = path.node.init;
      if (!libExports.isFunctionExpression(init)) return;
      analyzeProxy(path.node.id.name, init.params, init.body);
    },
    FunctionDeclaration(path) {
      if (!path.node.id) return;
      analyzeProxy(path.node.id.name, path.node.params, path.node.body);
    }
  });
  if (proxies.size === 0) return { transforms, count };
  const inlinedNames = /* @__PURE__ */ new Set();
  traverse$1(ast, {
    CallExpression(path) {
      if (!libExports.isIdentifier(path.node.callee)) return;
      const fnName = path.node.callee.name;
      const info = proxies.get(fnName);
      if (!info) return;
      const args = path.node.arguments;
      if (args.some((a) => libExports.isSpreadElement(a))) return;
      const loc = path.node.loc?.start;
      if ((info.type === "binary" || info.type === "logical") && args.length >= 2) {
        const newNode = info.type === "binary" ? libExports.binaryExpression(info.operator, args[0], args[1]) : libExports.logicalExpression(info.operator, args[0], args[1]);
        transforms.push({
          line: loc?.line ?? 0,
          column: loc?.column ?? 0,
          original: `${fnName}(...)`,
          replaced: `... ${info.operator} ...`,
          source: "ast-transform"
        });
        path.replaceWith(newNode);
        inlinedNames.add(fnName);
        count++;
        return;
      }
      if (info.type === "identity" && args.length === 1) {
        transforms.push({
          line: loc?.line ?? 0,
          column: loc?.column ?? 0,
          original: `${fnName}(x)`,
          replaced: "x",
          source: "ast-transform"
        });
        path.replaceWith(args[0]);
        inlinedNames.add(fnName);
        count++;
        return;
      }
      if (info.type === "unary" && args.length === 1) {
        const newNode = libExports.unaryExpression(info.operator, args[0]);
        transforms.push({
          line: loc?.line ?? 0,
          column: loc?.column ?? 0,
          original: `${fnName}(x)`,
          replaced: `${info.operator}x`,
          source: "ast-transform"
        });
        path.replaceWith(newNode);
        inlinedNames.add(fnName);
        count++;
        return;
      }
      if (info.type === "call") {
        return;
      }
      if (info.type === "member-call") {
        return;
      }
    }
  });
  if (inlinedNames.size > 0) {
    const stillReferenced = /* @__PURE__ */ new Set();
    traverse$1(ast, {
      Identifier(path) {
        if (!inlinedNames.has(path.node.name)) return;
        if (path.parentPath.isFunctionDeclaration() && path.parentPath.node.id === path.node) return;
        if (path.parentPath.isVariableDeclarator() && path.parentPath.node.id === path.node) return;
        if (path.key === "key" || path.key === "property") return;
        stillReferenced.add(path.node.name);
      }
    });
    traverse$1(ast, {
      "FunctionDeclaration|VariableDeclarator"(path) {
        let fnName = null;
        if (path.isFunctionDeclaration() && path.node.id) {
          fnName = path.node.id.name;
        } else if (path.isVariableDeclarator() && libExports.isIdentifier(path.node.id)) {
          fnName = path.node.id.name;
        }
        if (!fnName || !inlinedNames.has(fnName)) return;
        if (stillReferenced.has(fnName)) return;
        transforms.push({
          line: path.node.loc?.start?.line ?? 0,
          column: path.node.loc?.start?.column ?? 0,
          original: `function ${fnName}`,
          replaced: "(removed dead proxy)",
          source: "ast-transform"
        });
        if (path.isFunctionDeclaration()) {
          path.remove();
        } else {
          const parent = path.parentPath;
          if (parent.isVariableDeclaration() && parent.node.declarations.length === 1) {
            parent.remove();
          } else {
            path.remove();
          }
        }
        count++;
      }
    });
  }
  return { transforms, count };
}
function inferObjectMappings(ast, manager) {
  const results = [];
  traverse$1(ast, {
    VariableDeclarator(path) {
      if (!libExports.isIdentifier(path.node.id)) return;
      if (!libExports.isObjectExpression(path.node.init)) return;
      if (path.node.init.properties.length !== 0) return;
      const objName = path.node.id.name;
      if (!/^_0x/.test(objName)) return;
      const binding = path.scope.getBinding(objName);
      if (!binding) return;
      const propMap = {};
      let parentObj = null;
      for (const refPath of binding.referencePaths) {
        const memberPath = refPath.parentPath;
        if (!memberPath || !memberPath.isMemberExpression()) continue;
        const assignPath = memberPath.parentPath;
        if (!assignPath || !assignPath.isAssignmentExpression({ operator: "=" })) continue;
        if (assignPath.node.left !== memberPath.node) continue;
        const prop = memberPath.node.property;
        let propName = null;
        if (libExports.isStringLiteral(prop)) {
          propName = prop.value;
        } else if (libExports.isIdentifier(prop) && !memberPath.node.computed) {
          propName = prop.name;
        }
        if (!propName) continue;
        const right = assignPath.node.right;
        if (libExports.isMemberExpression(right)) {
          const obj = right.object;
          const rProp = right.property;
          let objStr = null;
          let propStr = null;
          if (libExports.isIdentifier(obj)) objStr = obj.name;
          if (libExports.isStringLiteral(rProp)) propStr = rProp.value;
          else if (libExports.isIdentifier(rProp) && !right.computed) propStr = rProp.name;
          if (objStr && propStr) {
            propMap[propName] = `${objStr}.${propStr}`;
            if (!parentObj && isBuiltinObject(objStr)) {
              parentObj = objStr;
            }
          }
        }
      }
      if (Object.keys(propMap).length > 0) {
        const mapping = {
          obfuscatedName: objName,
          realName: parentObj || "unknown",
          confidence: parentObj ? "inferred" : "manual",
          properties: propMap
        };
        results.push(mapping);
        manager.setObject(objName, mapping);
      }
    }
  });
  return results;
}
const BUILTIN_OBJECTS = /* @__PURE__ */ new Set([
  "console",
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "Math",
  "JSON",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Date",
  "RegExp",
  "Promise",
  "Map",
  "Set",
  "Symbol",
  "Proxy",
  "Reflect",
  "Error",
  "TypeError",
  "RangeError",
  "Uint8Array",
  "ArrayBuffer",
  "DataView",
  "TextEncoder",
  "TextDecoder",
  "XMLHttpRequest",
  "fetch",
  "FormData",
  "URL",
  "URLSearchParams",
  "localStorage",
  "sessionStorage",
  "crypto",
  "performance",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "atob",
  "btoa",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI"
]);
function isBuiltinObject(name) {
  return BUILTIN_OBJECTS.has(name);
}
function applyObjectMappings(ast, manager) {
  const transforms = [];
  let count = 0;
  const allMappings = manager.exportObjects();
  if (allMappings.length === 0) return { transforms, count };
  const objMap = /* @__PURE__ */ new Map();
  for (const m of allMappings) {
    if (m.confidence === "manual" && Object.keys(m.properties).length === 0) continue;
    objMap.set(m.obfuscatedName, m);
  }
  if (objMap.size === 0) return { transforms, count };
  traverse$1(ast, {
    MemberExpression(path) {
      const obj = path.node.object;
      if (!libExports.isIdentifier(obj)) return;
      const mapping = objMap.get(obj.name);
      if (!mapping) return;
      const binding = path.scope.getBinding(obj.name);
      if (!binding) return;
      if (binding.constantViolations.length > 0) return;
      const prop = path.node.property;
      let propName = null;
      if (libExports.isStringLiteral(prop) && path.node.computed) {
        propName = prop.value;
      } else if (libExports.isIdentifier(prop) && !path.node.computed) {
        propName = prop.name;
      }
      if (!propName) return;
      const realValue = mapping.properties[propName];
      if (!realValue) return;
      const dotIdx = realValue.indexOf(".");
      if (dotIdx === -1) return;
      const realObj = realValue.slice(0, dotIdx);
      const realProp = realValue.slice(dotIdx + 1);
      const parent = path.parentPath;
      if (parent && parent.isAssignmentExpression() && parent.node.left === path.node) {
        return;
      }
      const replacement = libExports.memberExpression(
        libExports.identifier(realObj),
        libExports.identifier(realProp),
        false
      );
      const loc = path.node.loc?.start;
      transforms.push({
        line: loc?.line ?? 0,
        column: loc?.column ?? 0,
        original: `${obj.name}.${propName}`,
        replaced: realValue,
        source: "ast-transform"
      });
      path.replaceWith(replacement);
      count++;
    }
  });
  return { transforms, count };
}
const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;
const generate = typeof _generate === "function" ? _generate : _generate.default;
function rec(node, original, replaced) {
  return {
    line: node.loc?.start.line ?? 0,
    column: node.loc?.start.column ?? 0,
    original,
    replaced,
    source: "ast-transform"
  };
}
function deadCodeRemoval(ast) {
  const transforms = [];
  let count = 0;
  traverse(ast, {
    IfStatement(path) {
      const evaluated = path.get("test").evaluate();
      if (!evaluated.confident) return;
      if (evaluated.value) {
        const consequent = path.node.consequent;
        const r = rec(path.node, "if(true){...}", "(consequent kept)");
        if (libExports.isBlockStatement(consequent)) {
          path.replaceWithMultiple(consequent.body);
        } else {
          path.replaceWith(consequent);
        }
        transforms.push(r);
        count++;
      } else {
        const r = path.node.alternate ? rec(path.node, "if(false){...}else{...}", "(alternate kept)") : rec(path.node, "if(false){...}", "(removed)");
        if (path.node.alternate) {
          const alt = path.node.alternate;
          if (libExports.isBlockStatement(alt)) {
            path.replaceWithMultiple(alt.body);
          } else {
            path.replaceWith(alt);
          }
        } else {
          path.remove();
        }
        transforms.push(r);
        count++;
      }
    },
    WhileStatement(path) {
      const evaluated = path.get("test").evaluate();
      if (evaluated.confident && !evaluated.value) {
        transforms.push(rec(path.node, "while(false){...}", "(removed)"));
        path.remove();
        count++;
      }
    },
    ConditionalExpression(path) {
      const testResult = path.get("test").evaluate();
      if (!testResult.confident) return;
      if (testResult.value) {
        transforms.push(rec(path.node, "cond ? A : B", "A (truthy)"));
        path.replaceWith(path.node.consequent);
      } else {
        transforms.push(rec(path.node, "cond ? A : B", "B (falsy)"));
        path.replaceWith(path.node.alternate);
      }
      count++;
    }
  });
  return { count, transforms };
}
function booleanRestore(ast) {
  const transforms = [];
  let count = 0;
  traverse(ast, {
    UnaryExpression(path) {
      if (path.node.operator !== "!") return;
      const arg = path.node.argument;
      if (libExports.isNumericLiteral(arg, { value: 0 })) {
        transforms.push(rec(path.node, "!0", "true"));
        path.replaceWith(libExports.booleanLiteral(true));
        count++;
        return;
      }
      if (libExports.isNumericLiteral(arg, { value: 1 })) {
        transforms.push(rec(path.node, "!1", "false"));
        path.replaceWith(libExports.booleanLiteral(false));
        count++;
        return;
      }
      if (libExports.isArrayExpression(arg) && arg.elements.length === 0) {
        transforms.push(rec(path.node, "![]", "false"));
        path.replaceWith(libExports.booleanLiteral(false));
        count++;
        return;
      }
      if (libExports.isStringLiteral(arg) && arg.value === "") {
        transforms.push(rec(path.node, '!""', "true"));
        path.replaceWith(libExports.booleanLiteral(true));
        count++;
        return;
      }
      if (libExports.isUnaryExpression(arg, { operator: "!" })) {
        const inner = arg.argument;
        if (libExports.isArrayExpression(inner) && inner.elements.length === 0) {
          transforms.push(rec(path.node, "!![]", "true"));
          path.replaceWith(libExports.booleanLiteral(true));
          count++;
          return;
        }
        if (libExports.isNumericLiteral(inner, { value: 0 })) {
          transforms.push(rec(path.node, "!!0", "false"));
          path.replaceWith(libExports.booleanLiteral(false));
          count++;
          return;
        }
        if (libExports.isNumericLiteral(inner, { value: 1 })) {
          transforms.push(rec(path.node, "!!1", "true"));
          path.replaceWith(libExports.booleanLiteral(true));
          count++;
          return;
        }
        if (libExports.isStringLiteral(inner) && inner.value === "") {
          transforms.push(rec(path.node, '!!""', "false"));
          path.replaceWith(libExports.booleanLiteral(false));
          count++;
          return;
        }
        if (libExports.isStringLiteral(inner) && inner.value !== "") {
          transforms.push(rec(path.node, '!!"..."', "true"));
          path.replaceWith(libExports.booleanLiteral(true));
          count++;
          return;
        }
      }
    }
  });
  return { count, transforms };
}
function constantFolding(ast) {
  const transforms = [];
  let count = 0;
  traverse(ast, {
    BinaryExpression(path) {
      const result = path.evaluate();
      if (!result.confident) return;
      const val = result.value;
      let before;
      try {
        before = generate(path.node, { compact: true }).code;
      } catch {
        before = "(expression)";
      }
      if (typeof val === "string") {
        transforms.push(rec(path.node, before, JSON.stringify(val)));
        path.replaceWith(libExports.stringLiteral(val));
        count++;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        transforms.push(rec(path.node, before, String(val)));
        if (val < 0) {
          path.replaceWith(libExports.unaryExpression("-", libExports.numericLiteral(-val)));
        } else {
          path.replaceWith(libExports.numericLiteral(val));
        }
        count++;
      } else if (typeof val === "boolean") {
        transforms.push(rec(path.node, before, String(val)));
        path.replaceWith(libExports.booleanLiteral(val));
        count++;
      }
    }
  });
  return { count, transforms };
}
function hexNumericRestore(ast) {
  const transforms = [];
  let count = 0;
  traverse(ast, {
    NumericLiteral(path) {
      const extra = path.node.extra;
      if (extra?.raw && /^0[xXoObB]/.test(extra.raw)) {
        transforms.push(rec(path.node, extra.raw, String(path.node.value)));
        delete path.node.extra;
        count++;
      }
    }
  });
  return { count, transforms };
}
const DISPATCH_ASSUMPTIONS = [
  "页面没有改写 String.prototype.split 与数组下标读取：字面量 split 得到按分隔符切开的普通数组，越界下标读到 undefined"
];
const range = (n) => ({
  start: n && typeof n.start === "number" ? n.start : null,
  end: n && typeof n.end === "number" ? n.end : null
});
class Reject extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function isTruthyConstant(test) {
  if (!test) return true;
  if (libExports.isBooleanLiteral(test)) return test.value;
  if (libExports.isNumericLiteral(test)) return test.value !== 0 && !Number.isNaN(test.value);
  if (libExports.isUnaryExpression(test, { operator: "!" })) {
    const a = test.argument;
    if (libExports.isNumericLiteral(a)) return a.value === 0 || Number.isNaN(a.value);
    if (libExports.isStringLiteral(a)) return a.value === "";
    if (libExports.isBooleanLiteral(a)) return !a.value;
    if (libExports.isUnaryExpression(a, { operator: "!" }) && libExports.isArrayExpression(a.argument) && a.argument.elements.length === 0) return true;
  }
  return false;
}
const isFunctionLike = (n) => libExports.isFunction(n) || libExports.isClass(n);
function walk(node, visit, loopDepth = 0, breakDepth = 0) {
  visit(node, loopDepth, breakDepth);
  const isLoop = libExports.isLoop(node);
  const isSwitch = libExports.isSwitchStatement(node);
  const keys = libExports.VISITOR_KEYS[node.type] || [];
  for (const k of keys) {
    const v = node[k];
    const kids = Array.isArray(v) ? v : v ? [v] : [];
    for (const c of kids) {
      if (!c || typeof c.type !== "string") continue;
      const ld = loopDepth + (isLoop ? 1 : 0);
      const bd = breakDepth + (isLoop || isSwitch ? 1 : 0);
      if (isFunctionLike(c)) {
        visit(c, ld, bd);
        continue;
      }
      walk(c, visit, ld, bd);
    }
  }
}
function hasEscapingJump(stmt) {
  let found = false;
  walk(stmt, (n, loopDepth, breakDepth) => {
    if (libExports.isBreakStatement(n) && !n.label && breakDepth === 0) found = true;
    if (libExports.isContinueStatement(n) && !n.label && loopDepth === 0) found = true;
  });
  return found;
}
function hasHoistedDeclaration(stmt) {
  if (libExports.isFunctionDeclaration(stmt)) return true;
  let found = false;
  walk(stmt, (n) => {
    if (libExports.isVariableDeclaration(n) && n.kind === "var") found = true;
    if (libExports.isFunctionDeclaration(n)) found = true;
  });
  return found;
}
const isLexicalTopLevel = (s) => libExports.isVariableDeclaration(s) && s.kind !== "var" || libExports.isClassDeclaration(s) || libExports.isFunctionDeclaration(s);
const evalCache = /* @__PURE__ */ new WeakMap();
function scopeHasEvalOrWith(block) {
  const hit = evalCache.get(block);
  if (hit !== void 0) return hit;
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (libExports.isWithStatement(n) || libExports.isCallExpression(n) && libExports.isIdentifier(n.callee, { name: "eval" })) {
      found = true;
      return;
    }
    for (const k of libExports.VISITOR_KEYS[n.type] || []) {
      const v = n[k];
      const kids = Array.isArray(v) ? v : v ? [v] : [];
      for (const c of kids) if (c && typeof c.type === "string") visit(c);
    }
  };
  visit(block);
  evalCache.set(block, found);
  return found;
}
function literalSplit(init) {
  if (!libExports.isCallExpression(init) || init.arguments.length !== 1) return null;
  const callee = init.callee;
  if (!libExports.isMemberExpression(callee) || !libExports.isStringLiteral(callee.object)) return null;
  const prop = callee.property;
  const isSplit = callee.computed ? libExports.isStringLiteral(prop, { value: "split" }) : libExports.isIdentifier(prop, { name: "split" });
  if (!isSplit) return null;
  const sep = init.arguments[0];
  if (!libExports.isStringLiteral(sep)) return null;
  return callee.object.value.split(sep.value);
}
function analyse(loopPath, sw, disc) {
  const loop = loopPath.node;
  if (libExports.isForStatement(loop) && loop.update) throw new Reject("loop-shape", "for 循环带更新表达式");
  if (!isTruthyConstant(loop.test)) throw new Reject("loop-shape", "循环条件不是恒真的字面量");
  const body = loop.body;
  if (body.body.length !== 2 || body.body[0] !== sw || !libExports.isBreakStatement(body.body[1]) || body.body[1].label) {
    throw new Reject("loop-shape", "循环体不是「switch + 一条 break」：调度表读完后的行为无法确定");
  }
  if (loopPath.parentPath && loopPath.parentPath.isLabeledStatement()) throw new Reject("labeled-loop", "循环带标签，可能被内部的带标签跳转引用");
  const container = loopPath.parentPath?.node;
  const inList = loopPath.inList && (libExports.isBlockStatement(container) || libExports.isProgram(container) || libExports.isSwitchCase(container));
  const statementSlot = !loopPath.inList && (libExports.isIfStatement(container) && (loopPath.key === "consequent" || loopPath.key === "alternate") || libExports.isLoop(container) && loopPath.key === "body");
  if (!inList && !statementSlot) throw new Reject("not-in-statement-list", "循环不在语句列表里，也不是 if / 循环的语句体，无法展开");
  const prop = disc.property;
  if (prop.operator !== "++" || prop.prefix || !libExports.isIdentifier(prop.argument)) throw new Reject("dispatcher-shape", "调度下标不是后置自增 I++");
  const orderName = disc.object.name;
  const indexName = prop.argument.name;
  if (orderName === indexName) throw new Reject("dispatcher-shape", "调度表与下标是同一个变量");
  const orderBinding = loopPath.scope.getBinding(orderName);
  const indexBinding = loopPath.scope.getBinding(indexName);
  if (!orderBinding || !orderBinding.path.isVariableDeclarator()) throw new Reject("order-not-literal", "调度表 " + orderName + " 不是变量声明");
  if (!indexBinding || !indexBinding.path.isVariableDeclarator()) throw new Reject("index-rewritten", "下标 " + indexName + " 不是变量声明");
  const orderDecl = orderBinding.path.node;
  const orderTable = literalSplit(orderDecl.init);
  if (!orderTable) throw new Reject("order-not-literal", "调度表 " + orderName + " 的初值不是字符串字面量的 split");
  if (indexBinding.kind === "const") throw new Reject("index-rewritten", "下标 " + indexName + " 是 const：原程序的 " + indexName + "++ 会抛 TypeError");
  const indexDecl = indexBinding.path.node;
  const idx = indexDecl.init;
  if (!libExports.isNumericLiteral(idx) || !Number.isInteger(idx.value) || idx.value < 0) throw new Reject("index-rewritten", "下标 " + indexName + " 的初值不是非负整数字面量");
  const orderWrites = orderBinding.constantViolations.filter((p) => p.node !== orderDecl);
  if (orderWrites.length > 0) throw new Reject("order-rewritten", "调度表 " + orderName + " 在别处被重新赋值");
  if (orderBinding.referencePaths.length !== 1 || orderBinding.referencePaths[0].node !== disc.object) {
    throw new Reject("order-rewritten", "调度表 " + orderName + " 在调度处之外还被读取（可能被改写或外泄）");
  }
  const indexWrites = indexBinding.constantViolations.filter((p) => p.node !== prop && p.node !== indexDecl);
  const indexReads = indexBinding.referencePaths.filter((p) => p.node !== prop.argument);
  if (indexWrites.length > 0 || indexReads.length > 0 || !indexBinding.constantViolations.some((p) => p.node === prop)) {
    throw new Reject("index-rewritten", "下标 " + indexName + " 在调度处之外还被读写");
  }
  for (const b of [orderBinding, indexBinding]) {
    if (libExports.isProgram(b.scope.block) && b.scope.block.sourceType !== "module") {
      throw new Reject("global-binding", b.identifier.name + " 声明在脚本顶层，是全局变量，别的脚本可能读写");
    }
    const declStmt = b.path.parentPath;
    if (!declStmt || !declStmt.isVariableDeclaration()) throw new Reject("declaration-not-before", "找不到 " + b.identifier.name + " 的声明语句");
    const inForInit = libExports.isForStatement(loop) && loop.init === declStmt.node;
    const earlierSibling = !!inList && declStmt.parentPath === loopPath.parentPath && declStmt.listKey === loopPath.listKey && typeof declStmt.key === "number" && typeof loopPath.key === "number" && declStmt.key < loopPath.key;
    if (!inForInit && !earlierSibling) {
      throw new Reject("declaration-not-before", b.identifier.name + " 的声明不在循环之前的同一语句列表里，进入循环时不一定是初值");
    }
    if (scopeHasEvalOrWith(b.scope.block)) throw new Reject("eval-or-with", "所在作用域里有 with 或直接 eval，绑定分析不可信");
  }
  const keyIndex = /* @__PURE__ */ new Map();
  sw.cases.forEach((c, i) => {
    if (!c.test) throw new Reject("default-case", "switch 有 default：读完调度表后会进入 default");
    if (!libExports.isStringLiteral(c.test)) throw new Reject("case-test-not-string", "case 的判定值不是字符串字面量");
    if (keyIndex.has(c.test.value)) throw new Reject("duplicate-case", 'case "' + c.test.value + '" 出现了两次');
    keyIndex.set(c.test.value, i);
  });
  const executed = [];
  const segments = [];
  const visited = /* @__PURE__ */ new Set();
  let exit = "exhausted";
  for (let k = idx.value; ; k++) {
    if (k >= orderTable.length) {
      exit = "exhausted";
      break;
    }
    const key = orderTable[k];
    const ci = keyIndex.get(key);
    if (ci === void 0) {
      exit = "unmatched";
      break;
    }
    if (visited.has(ci)) throw new Reject("case-repeated", 'case "' + key + '" 被执行了不止一次');
    visited.add(ci);
    const clause = sw.cases[ci];
    let cons = clause.consequent;
    if (cons.length === 1 && libExports.isBlockStatement(cons[0])) cons = cons[0].body;
    const last = cons[cons.length - 1];
    let term;
    if (libExports.isContinueStatement(last) && !last.label) term = "continue";
    else if (libExports.isBreakStatement(last) && !last.label) term = "break";
    else if (libExports.isReturnStatement(last)) term = "return";
    else if (libExports.isThrowStatement(last)) term = "throw";
    else throw new Reject("fallthrough", 'case "' + key + '" 没有以 continue / break / return / throw 结尾，会贯穿到下一项');
    const keep = term === "continue" || term === "break" ? cons.slice(0, -1) : cons;
    for (const s of keep) {
      if (isLexicalTopLevel(s)) throw new Reject("lexical-declaration", 'case "' + key + '" 顶层有 let / const / class / 函数声明，移到外层会改变作用域');
      if (libExports.isExpressionStatement(s) && libExports.isStringLiteral(s.expression)) throw new Reject("directive-like", 'case "' + key + '" 里有单独的字符串语句，展开后可能成为指令序言');
      if (hasEscapingJump(s)) throw new Reject("jump-unknown", 'case "' + key + '" 里有指向本循环或本 switch 的 break / continue，跳转效果无法确定');
    }
    executed.push(key);
    segments.push({ key, clause, stmts: keep });
    if (term === "break") {
      exit = "break";
      break;
    }
    if (term === "return") {
      exit = "return";
      break;
    }
    if (term === "throw") {
      exit = "throw";
      break;
    }
  }
  const dropped = sw.cases.filter((_, i) => !visited.has(i));
  for (const c of dropped) {
    if (c.consequent.some(isLexicalTopLevel)) {
      throw new Reject("dead-case-declaration", 'case "' + c.test.value + '" 没被执行，但顶层有 let / const / class 声明：它在整个 switch 块里遮蔽外层同名变量，删掉会改变名字解析');
    }
    if (c.consequent.some(hasHoistedDeclaration)) {
      throw new Reject("dead-case-declaration", 'case "' + c.test.value + '" 没被执行，但里面有 var / 函数声明，删掉会改变变量提升');
    }
  }
  return { loopPath, orderTable, startIndex: idx.value, executed, exit, segments, dropped, orderBinding, indexBinding, asBlock: !inList };
}
function apply(plan) {
  const { loopPath } = plan;
  const loop = loopPath.node;
  const record2 = {
    loop: range(loop),
    line: loop.loc?.start.line ?? 0,
    column: loop.loc?.start.column ?? -1,
    orderTable: plan.orderTable,
    startIndex: plan.startIndex,
    executed: plan.executed,
    exit: plan.exit,
    segments: plan.segments.map((s) => ({ key: s.key, caseRange: range(s.clause), statements: s.stmts.map(range) })),
    removedDeclarators: [range(plan.orderBinding.path.node), range(plan.indexBinding.path.node)],
    droppedCases: plan.dropped.map((c) => c.test.value),
    assumptions: DISPATCH_ASSUMPTIONS,
    original: generate(loop, { compact: true }).code.slice(0, 160)
  };
  const out = [];
  let wrap = plan.asBlock;
  const dispatchDecls = /* @__PURE__ */ new Set([plan.orderBinding.path.node, plan.indexBinding.path.node]);
  if (libExports.isForStatement(loop) && loop.init) {
    if (libExports.isVariableDeclaration(loop.init)) {
      const rest = loop.init.declarations.filter((d) => !dispatchDecls.has(d));
      if (rest.length > 0) {
        if (loop.init.kind !== "var") wrap = true;
        loop.init.declarations = rest;
        out.push(loop.init);
      }
    } else {
      out.push(libExports.expressionStatement(loop.init));
    }
  }
  for (const s of plan.segments) out.push(...s.stmts);
  const outside = [plan.orderBinding, plan.indexBinding].map((b) => b.path).filter((p) => !(libExports.isForStatement(loop) && loop.init === p.parentPath?.node));
  if (wrap) loopPath.replaceWith(libExports.blockStatement(out));
  else if (out.length > 0) loopPath.replaceWithMultiple(out);
  else loopPath.remove();
  for (const p of outside) {
    const decl = p.parentPath;
    if (!decl || !decl.isVariableDeclaration() || decl.removed) continue;
    decl.node.declarations = decl.node.declarations.filter((d) => !dispatchDecls.has(d));
    if (decl.node.declarations.length === 0) decl.remove();
  }
  return record2;
}
function unflattenFixedDispatchers(ast) {
  const applied = [];
  const rejected = [];
  const seen = /* @__PURE__ */ new WeakSet();
  const onLoop = (path) => {
    const loop = path.node;
    if (seen.has(loop)) return;
    seen.add(loop);
    if (!libExports.isBlockStatement(loop.body)) return;
    const sw = loop.body.body.find((s) => libExports.isSwitchStatement(s));
    if (!sw) return;
    const disc = sw.discriminant;
    if (!libExports.isMemberExpression(disc) || !disc.computed || !libExports.isIdentifier(disc.object) || !libExports.isUpdateExpression(disc.property)) return;
    try {
      applied.push(apply(analyse(path, sw, disc)));
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      rejected.push({ loop: range(loop), line: loop.loc?.start.line ?? 0, column: loop.loc?.start.column ?? -1, code: e.code, message: e.message });
    }
  };
  traverse(ast, {
    WhileStatement: { exit: onLoop },
    ForStatement: { exit: onLoop }
  });
  return { applied, rejected };
}
function controlFlowRecovery(ast) {
  const { applied, rejected } = unflattenFixedDispatchers(ast);
  const transforms = applied.map((r) => {
    const fake = { loc: { start: { line: r.line, column: Math.max(0, r.column) } } };
    return rec(fake, r.original, `按调度顺序 ${r.executed.join("|")} 展开为 ${r.segments.reduce((n, s) => n + s.statements.length, 0)} 条语句`);
  });
  return { count: applied.length, transforms, rejected };
}
function isInsideInfra(refPath, infraNames) {
  let current = refPath.parentPath;
  while (current) {
    const node = current.node;
    if (libExports.isFunctionDeclaration(node) && node.id && infraNames.has(node.id.name)) return true;
    if (libExports.isVariableDeclarator(node) && libExports.isIdentifier(node.id) && infraNames.has(node.id.name)) return true;
    if (libExports.isExpressionStatement(node) && libExports.isCallExpression(node.expression) && (libExports.isFunctionExpression(node.expression.callee) || libExports.isArrowFunctionExpression(node.expression.callee))) {
      if (node.expression.arguments.some((a) => libExports.isIdentifier(a) && infraNames.has(a.name))) return true;
    }
    current = current.parentPath;
  }
  return false;
}
function removeDeclPath(declPath) {
  if (libExports.isVariableDeclarator(declPath.node)) {
    const parent = declPath.parentPath;
    if (parent && libExports.isVariableDeclaration(parent.node) && parent.node.declarations.length === 1) {
      parent.remove();
    } else {
      declPath.remove();
    }
  } else {
    declPath.remove();
  }
}
function deadDecoderRemoval(ast, decoders) {
  const transforms = [];
  let count = 0;
  const infraNames = /* @__PURE__ */ new Set();
  for (const d of decoders) {
    infraNames.add(d.name);
    infraNames.add(d.arrayName);
  }
  traverse(ast, {
    Program(programPath) {
      programPath.scope.crawl();
      for (const decoder of decoders) {
        const fnBinding = programPath.scope.getBinding(decoder.name);
        if (fnBinding) {
          const hasExternal = fnBinding.referencePaths.some(
            (ref) => !isInsideInfra(ref, infraNames)
          );
          if (!hasExternal) {
            transforms.push(rec(fnBinding.path.node, `function ${decoder.name}`, "(removed)"));
            removeDeclPath(fnBinding.path);
            count++;
            programPath.scope.crawl();
          }
        }
        const bodyPaths = programPath.get("body");
        for (const stmtPath of bodyPaths) {
          if (!stmtPath.isExpressionStatement()) continue;
          const expr = stmtPath.node.expression;
          if (!libExports.isCallExpression(expr)) continue;
          if (!libExports.isFunctionExpression(expr.callee) && !libExports.isArrowFunctionExpression(expr.callee)) continue;
          if (expr.arguments.some((a) => libExports.isIdentifier(a, { name: decoder.arrayName }))) {
            transforms.push(rec(stmtPath.node, "(rotation IIFE)", "(removed)"));
            stmtPath.remove();
            count++;
            programPath.scope.crawl();
            break;
          }
        }
        const arrBinding = programPath.scope.getBinding(decoder.arrayName);
        if (arrBinding) {
          const hasExternal = arrBinding.referencePaths.some(
            (ref) => !isInsideInfra(ref, infraNames)
          );
          if (!hasExternal) {
            transforms.push(rec(arrBinding.path.node, `var ${decoder.arrayName}`, "(removed)"));
            removeDeclPath(arrBinding.path);
            count++;
            programPath.scope.crawl();
          }
        }
      }
      programPath.stop();
    }
  });
  return { count, transforms };
}
function identifierRename(ast) {
  const transforms = [];
  let count = 0;
  const OB_PATTERN = /^_0x[a-f0-9]{4,}/i;
  let funcCounter = 0;
  let varCounter = 0;
  let paramCounter = 0;
  const processed = /* @__PURE__ */ new WeakSet();
  traverse(ast, {
    Scope(path) {
      const names = Object.keys(path.scope.bindings);
      for (const name of names) {
        if (!OB_PATTERN.test(name)) continue;
        const binding = path.scope.getBinding(name);
        if (!binding) continue;
        if (processed.has(binding.path.node)) continue;
        processed.add(binding.path.node);
        let newName;
        const bNode = binding.path.node;
        if (libExports.isFunctionDeclaration(bNode) || libExports.isVariableDeclarator(bNode) && bNode.init && libExports.isFunctionExpression(bNode.init)) {
          newName = `func${++funcCounter}`;
        } else if (binding.kind === "param") {
          newName = `p${++paramCounter}`;
        } else {
          newName = `v${++varCounter}`;
        }
        transforms.push(rec(bNode, name, newName));
        path.scope.rename(name, newName);
        count++;
      }
    }
  });
  return { count, transforms };
}
class MappingManager {
  entries = /* @__PURE__ */ new Map();
  objects = /* @__PURE__ */ new Map();
  /** 添加或更新映射，高置信度覆盖低置信度 */
  set(key, entry) {
    const existing = this.entries.get(key);
    if (existing && confidenceRank(existing.confidence) >= confidenceRank(entry.confidence)) {
      return;
    }
    this.entries.set(key, entry);
  }
  get(key) {
    return this.entries.get(key);
  }
  has(key) {
    return this.entries.has(key);
  }
  /** 批量导入映射 */
  import(records) {
    for (const [key, entry] of Object.entries(records)) {
      this.set(key, entry);
    }
  }
  /** 导出为纯对象 */
  export() {
    return Object.fromEntries(this.entries);
  }
  get size() {
    return this.entries.size;
  }
  /** 对象映射（第二阶段） */
  setObject(name, mapping) {
    this.objects.set(name, mapping);
  }
  getObject(name) {
    return this.objects.get(name);
  }
  exportObjects() {
    return [...this.objects.values()];
  }
}
function confidenceRank(c) {
  switch (c) {
    case "confirmed":
      return 3;
    case "inferred":
      return 2;
    case "manual":
      return 1;
    default:
      return 0;
  }
}
const MAX_PASSES$1 = 10;
async function recover(code, options = {}) {
  const t0 = performance.now();
  const manager = new MappingManager();
  const allTransforms = [];
  if (options.externalMappings) {
    manager.import(options.externalMappings);
  }
  const ast = parseCode(code);
  const decoders = detectDecoders(ast, code);
  if (options.useSandbox !== false) {
    for (const decoder of decoders) {
      const decoderMappings = await buildDecoderMappings(decoder, ast, code, options);
      manager.import(decoderMappings);
    }
  }
  const callResult = transformCalls(ast, code, decoders, manager.export());
  allTransforms.push(...callResult.transforms);
  let passes = 0;
  for (let pass = 0; pass < MAX_PASSES$1; pass++) {
    let passCount = 0;
    const dcr = deadCodeRemoval(ast);
    allTransforms.push(...dcr.transforms);
    passCount += dcr.count;
    const br = booleanRestore(ast);
    allTransforms.push(...br.transforms);
    passCount += br.count;
    const cf = constantFolding(ast);
    allTransforms.push(...cf.transforms);
    passCount += cf.count;
    const hnr = hexNumericRestore(ast);
    allTransforms.push(...hnr.transforms);
    passCount += hnr.count;
    const cfr = controlFlowRecovery(ast);
    allTransforms.push(...cfr.transforms);
    passCount += cfr.count;
    const proxy = inlineProxyFunctions(ast);
    allTransforms.push(...proxy.transforms);
    passCount += proxy.count;
    if (options.enableObjectMapping) {
      inferObjectMappings(ast, manager);
      const objReplace = applyObjectMappings(ast, manager);
      allTransforms.push(...objReplace.transforms);
      passCount += objReplace.count;
    }
    const member = transformComputedToStatic(ast);
    allTransforms.push(...member.transforms);
    passCount += member.count;
    passes++;
    if (passCount === 0) break;
  }
  const ddr = deadDecoderRemoval(ast, decoders);
  allTransforms.push(...ddr.transforms);
  const ir = identifierRename(ast);
  allTransforms.push(...ir.transforms);
  const outputCode = generateCode(ast);
  return {
    code: outputCode,
    transforms: allTransforms,
    mappings: manager.export(),
    objectMappings: manager.exportObjects(),
    decoders,
    stats: {
      totalCalls: callResult.resolved + callResult.skipped,
      resolvedCalls: allTransforms.length,
      skippedCalls: callResult.skipped,
      timeTaken: performance.now() - t0,
      passes
    }
  };
}
function rejectionOf(c, reasons) {
  return { scriptId: c.scriptId, groupId: c.groupId, position: c.position, callText: c.callText, reasons };
}
async function applyVerifiedReplacements(dryRunResult, script) {
  const rejected = [];
  const candidates = dryRunResult.candidates;
  const unchanged = () => ({ code: script.source, applied: [], rejected, stats: buildStats([], rejected) });
  if (candidates.length === 0) return unchanged();
  const truncatedGroups = /* @__PURE__ */ new Set();
  for (const c of candidates) {
    if (c.callLocationsTruncated !== false) truncatedGroups.add(c.groupId);
  }
  const notTruncated = [];
  for (const c of candidates) {
    if (truncatedGroups.has(c.groupId)) {
      rejected.push(rejectionOf(c, [{ code: "call-locations-truncated", message: "该函数的调用位置列表被截断（或标记缺失），无法确认所有调用点，整组拒绝" }]));
    } else {
      notTruncated.push(c);
    }
  }
  if (notTruncated.length === 0) return unchanged();
  const currentHash = await computeScriptHash(script.source);
  const identityOk = [];
  for (const c of notTruncated) {
    if (c.scriptId !== script.scriptId) {
      rejected.push(rejectionOf(c, [{ code: "script-id-mismatch", message: `脚本 ID 不匹配：候选 ${c.scriptId} vs 当前 ${script.scriptId}` }]));
      continue;
    }
    if (c.scriptHash !== currentHash) {
      rejected.push(rejectionOf(c, [{ code: "script-version-mismatch", message: "脚本版本不匹配：源码已变化" }]));
      continue;
    }
    identityOk.push(c);
  }
  if (identityOk.length === 0) return unchanged();
  const intervals = validateIntervals(identityOk, script.source.length);
  rejected.push(...intervals.rejected);
  if (intervals.valid.length === 0) return unchanged();
  const located = validateASTPositions(intervals.valid, script);
  rejected.push(...located.rejected);
  if (located.valid.length === 0) return unchanged();
  const literals = validateLiterals(located.valid, script.source);
  rejected.push(...literals.rejected);
  if (literals.valid.length === 0) return unchanged();
  const sorted = [...literals.valid].sort((a, b) => b.start - a.start);
  const done = [];
  try {
    let modified = script.source;
    for (const c of sorted) {
      let text;
      try {
        text = generateLiteral(c.value);
      } catch (err) {
        rejected.push(rejectionOf(c, [{ code: "literal-generation-failed", message: `字面量生成失败: ${err}` }]));
        continue;
      }
      const original = modified.slice(c.start, c.end);
      modified = modified.slice(0, c.start) + text + modified.slice(c.end);
      done.push({ candidate: c, record: { scriptId: c.scriptId, groupId: c.groupId, position: c.position, original, replaced: text, start: c.start, end: c.end } });
    }
    try {
      parseCode(modified);
    } catch (parseErr) {
      const all = [
        ...rejected,
        ...done.map((d) => rejectionOf(d.candidate, [{ code: "parse-failed-after-replacement", message: `替换后代码解析失败，整体回滚：${parseErr}` }]))
      ];
      return { code: script.source, applied: [], rejected: all, stats: buildStats([], all) };
    }
    const applied = done.map((d) => d.record).reverse();
    return { code: modified, applied, rejected, stats: buildStats(applied, rejected) };
  } catch (err) {
    const all = [
      ...rejected,
      { scriptId: script.scriptId, groupId: "", position: { lineNumber: -1, columnNumber: -1 }, callText: "", reasons: [{ code: "replacement-failed", message: `替换过程异常: ${err}` }] }
    ];
    return { code: script.source, applied: [], rejected: all, stats: buildStats([], all) };
  }
}
function validateIntervals(candidates, sourceLength) {
  const wellFormed = [];
  const rejected = [];
  for (const c of candidates) {
    const reasons = [];
    if (!Number.isInteger(c.start) || !Number.isInteger(c.end) || c.start >= c.end) {
      reasons.push({ code: "invalid-interval", message: `区间无效: start(${c.start}) 与 end(${c.end}) 不是 start < end 的整数` });
    }
    if (c.start < 0 || c.end > sourceLength) {
      reasons.push({ code: "interval-out-of-range", message: `区间超出源码范围: [${c.start}, ${c.end}) vs [0, ${sourceLength})` });
    }
    if (reasons.length > 0) rejected.push(rejectionOf(c, reasons));
    else wellFormed.push(c);
  }
  const sorted = [...wellFormed].sort((a, b) => a.start - b.start || a.end - b.end);
  const clusters = [];
  let clusterEnd = -1;
  for (const c of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && c.start < clusterEnd) {
      last.push(c);
      clusterEnd = Math.max(clusterEnd, c.end);
    } else {
      clusters.push([c]);
      clusterEnd = c.end;
    }
  }
  const valid = [];
  for (const cluster of clusters) {
    if (cluster.length === 1) {
      valid.push(cluster[0]);
    } else {
      for (const c of cluster) {
        rejected.push(rejectionOf(c, [{ code: "interval-overlapping", message: "区间与其他候选重叠或嵌套，重叠簇内的候选全部拒绝" }]));
      }
    }
  }
  return { valid, rejected };
}
function validateASTPositions(candidates, script) {
  const valid = [];
  const rejected = [];
  const { ast } = getScriptAst(script);
  if (!ast) {
    return { valid: [], rejected: candidates.map((c) => rejectionOf(c, [{ code: "ast-unavailable", message: "AST 不可用" }])) };
  }
  for (const c of candidates) {
    if (script.source.slice(c.start, c.end) !== c.callText) {
      rejected.push(rejectionOf(c, [{ code: "source-text-mismatch", message: `候选的 callText 与当前源码 [${c.start}, ${c.end}) 处的文本不一致` }]));
      continue;
    }
    const hits = findCallPathsAt(ast, c.position);
    if (hits.length === 0) {
      rejected.push(rejectionOf(c, [{ code: "ast-position-not-found", message: "AST 定位失败：该位置没有 CallExpression" }]));
    } else if (hits.length > 1) {
      rejected.push(rejectionOf(c, [{ code: "ast-position-ambiguous", message: "AST 定位不唯一：该位置有多个 CallExpression" }]));
    } else {
      const hit = hits[0];
      const node = hit.path.node;
      if (hit.kind !== "call-start" || node.start !== c.start || node.end !== c.end) {
        rejected.push(rejectionOf(c, [{ code: "ast-range-mismatch", message: `AST 节点范围 [${node.start}, ${node.end}) 与候选区间 [${c.start}, ${c.end}) 不一致，或位置不是调用表达式的起点` }]));
      } else {
        const parentProblem = replacementParentProblem(node, hit.path.parent, c.value);
        if (parentProblem) rejected.push(rejectionOf(c, [parentProblem]));
        else valid.push(c);
      }
    }
  }
  return { valid, rejected };
}
function validateLiterals(candidates, source) {
  const valid = [];
  const rejected = [];
  for (const c of candidates) {
    const v = c.value;
    let problem = null;
    let text = "";
    if (typeof v === "number") {
      if (!Number.isFinite(v) || v < 0 || Object.is(v, -0)) {
        problem = { code: "unsupported-literal-value", message: `数字 ${String(v)} 不是有限非负数字，生成的不是普通字面量，不替换` };
      }
    } else if (typeof v !== "string" && typeof v !== "boolean" && v !== null) {
      problem = { code: "unsupported-literal-value", message: `值类型 ${typeof v} 不能表示为字面量` };
    }
    if (!problem) {
      try {
        text = generateLiteral(c.value);
      } catch (err) {
        problem = { code: "literal-generation-failed", message: `字面量生成失败: ${err}` };
      }
    }
    if (!problem && typeof v !== "string") {
      const next = source.charAt(c.end);
      if (next !== "" && /[A-Za-z0-9_$\u0080-\uffff]/.test(next)) {
        problem = { code: "token-boundary", message: `字面量 ${text} 后面紧跟 ${next}，替换会把两者连成一个词法单元，改变语义或造成语法错误` };
      } else if (next === "." && /^[0-9]+$/.test(text)) {
        problem = { code: "numeric-member-access", message: `整数字面量 ${text} 后面紧跟 .，会被解析成小数点，造成语法错误` };
      }
    }
    if (!problem && c.replacement !== literalTextOf(c.value)) {
      problem = { code: "replacement-value-mismatch", message: `候选的 replacement（${JSON.stringify(c.replacement)}）与 value 按生成公式得到的字面量不一致：候选自相矛盾，可能被修改过，不替换` };
    }
    if (problem) rejected.push(rejectionOf(c, [problem]));
    else valid.push(c);
  }
  return { valid, rejected };
}
function generateLiteral(value) {
  const node = libExports.valueToNode(value);
  const result = libExports$1.generate(node, { concise: true });
  return result.code;
}
function buildStats(applied, rejected) {
  const byReason = {};
  for (const r of rejected) {
    for (const reason of r.reasons) {
      byReason[reason.code] = (byReason[reason.code] || 0) + 1;
    }
  }
  return {
    total: applied.length + rejected.length,
    applied: applied.length,
    rejected: rejected.length,
    byReason
  };
}
const EXCLUDED_RULES = [
  { rule: "string-decoder", reason: "按调用文本静态求值并替换，会扩散到未观测的同文本调用和被遮蔽的同名函数" },
  { rule: "inline-proxy", reason: "代理函数内联改变调用形态，无法逐位置证明与原调用等价" },
  { rule: "object-mapping", reason: "对象映射推断依赖对象未被改写，未做逐位置证明" },
  { rule: "dead-decoder-removal", reason: "未观测的调用仍需要解码函数，不能删除" },
  { rule: "identifier-rename", reason: "重命名属于推测，会破坏与原文的对应" }
];
const MAX_PASSES = 10;
async function buildRestoredView(script, dry) {
  const source = script.source;
  const sourceHash = await computeScriptHash(source);
  const own = dry ? { ...dry, candidates: dry.candidates.filter((c) => c.scriptId === script.scriptId) } : { candidates: [] };
  const runtime = await applyVerifiedReplacements(own, script);
  const derived = runtime.code;
  const origLines = lineStarts(source);
  const splices = [...runtime.applied].sort((a, b) => a.start - b.start);
  const changes = [];
  for (const a of splices) {
    const pos = toLineCol(origLines, a.start);
    changes.push({ kind: "runtime", rule: "verified-call", line: pos.line, column: pos.column, exact: true, original: a.original, replaced: a.replaced });
  }
  const mapStart = (d) => {
    let delta = 0;
    for (const a of splices) {
      const dStart = a.start + delta;
      const dEnd = dStart + a.replaced.length;
      if (d < dStart) break;
      if (d === dStart) return { offset: a.start, exact: true };
      if (d < dEnd) return { offset: a.start, exact: false };
      delta += a.replaced.length - (a.end - a.start);
    }
    return { offset: d - delta, exact: true };
  };
  const mapEnd = (d) => {
    let delta = 0;
    for (const a of splices) {
      const dStart = a.start + delta;
      const dEnd = dStart + a.replaced.length;
      if (d <= dStart) break;
      if (d <= dEnd) return a.end;
      delta += a.replaced.length - (a.end - a.start);
    }
    return d - delta;
  };
  const originalRange = ({ start, end }) => ({
    start: start === null ? null : mapStart(start).offset,
    end: end === null ? null : mapEnd(end)
  });
  const originalLoop = (range2) => {
    const loop = originalRange(range2);
    const pos = loop.start === null ? { line: 0, column: -1 } : toLineCol(origLines, loop.start);
    return { loop, ...pos };
  };
  const ast = parseCode(derived);
  const raws = [];
  let dispatchRejections = [];
  let passes = 0;
  for (let i = 0; i < MAX_PASSES; i++) {
    const before = raws.length;
    foldLiterals(ast, raws);
    staticMembers(ast, raws);
    radixNumbers(ast, raws);
    constantBranches(ast, raws);
    const dispatches = unflattenFixedDispatchers(ast);
    for (const record2 of dispatches.applied) {
      const { loop, line, column } = originalLoop(record2.loop);
      const exact = record2.loop.start !== null && loop.end !== null && mapStart(record2.loop.start).exact;
      changes.push({
        kind: "static",
        rule: "fixed-dispatch",
        line,
        column,
        exact,
        original: exact ? source.slice(loop.start, loop.end) : record2.original,
        replaced: record2.executed.length ? "按执行顺序展开：" + record2.executed.join(" → ") : "调度表未命中分支，移除空循环",
        dispatch: {
          loop,
          orderTable: record2.orderTable,
          startIndex: record2.startIndex,
          executed: record2.executed,
          exit: record2.exit,
          segments: record2.segments.map(({ key, caseRange, statements }) => ({
            key,
            caseRange: originalRange(caseRange),
            statements: statements.map(originalRange)
          })),
          removedDeclarators: record2.removedDeclarators.map(originalRange),
          droppedCases: record2.droppedCases,
          assumptions: record2.assumptions
        }
      });
    }
    dispatchRejections = dispatches.rejected;
    passes++;
    if (raws.length === before && dispatches.applied.length === 0) break;
  }
  guardDirectivePrologues(ast);
  for (const r of raws) {
    if (r.start === null || r.end === null) {
      changes.push({ kind: "static", rule: r.rule, line: 0, column: -1, exact: false, original: r.derivedText, replaced: r.replaced });
      continue;
    }
    const s = mapStart(r.start);
    const e = Math.max(s.offset, mapEnd(r.end));
    const pos = toLineCol(origLines, s.offset);
    const exact = s.exact && !r.inexact;
    changes.push({ kind: "static", rule: r.rule, line: pos.line, column: pos.column, exact, original: exact ? source.slice(s.offset, e) : r.derivedText, replaced: r.replaced });
  }
  const generated = generateCodeWithLineOrigins(ast, derived);
  changes.sort((a, b) => a.line - b.line || a.column - b.column || (a.kind === b.kind ? 0 : a.kind === "runtime" ? -1 : 1));
  return {
    code: generated.code,
    lineOrigins: generated.lineOrigins.map((d) => d < 0 ? -1 : mapStart(d).offset),
    sourceHash,
    scriptId: script.scriptId,
    runtime,
    changes,
    dispatchRejections: dispatchRejections.map((r) => ({ ...r, ...originalLoop(r.loop) })),
    excludedRules: EXCLUDED_RULES,
    passes
  };
}
function lineStarts(text) {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue;
    if (c === 10 || c === 13 || c === 8232 || c === 8233) out.push(i + 1);
  }
  return out;
}
function toLineCol(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] };
}
const compactCode = (node) => generate(node, { compact: true }).code;
function record(path, rule, replaced, out) {
  const n = path.node;
  if (typeof n.start === "number" && typeof n.end === "number") {
    out.push({ rule, start: n.start, end: n.end, inexact: false, derivedText: compactCode(n), replaced });
    return;
  }
  const anc = path.findParent((p) => typeof p.node.start === "number");
  out.push({ rule, start: anc?.node.start ?? null, end: anc?.node.end ?? null, inexact: true, derivedText: compactCode(n), replaced });
}
const FOLDABLE_BINARY = /* @__PURE__ */ new Set(["+", "-", "*", "/", "%", "**", "==", "!=", "===", "!==", "<", "<=", ">", ">=", "<<", ">>", ">>>", "&", "|", "^"]);
function literalOnly(node) {
  if (!node) return false;
  if (libExports.isStringLiteral(node) || libExports.isNumericLiteral(node) || libExports.isBooleanLiteral(node) || libExports.isNullLiteral(node)) return true;
  if (libExports.isUnaryExpression(node)) return ["-", "+", "!", "~"].includes(node.operator) && literalOnly(node.argument);
  if (libExports.isBinaryExpression(node)) return FOLDABLE_BINARY.has(node.operator) && !libExports.isPrivateName(node.left) && literalOnly(node.left) && literalOnly(node.right);
  return false;
}
function evalLiteral(path) {
  if (!literalOnly(path.node)) return { ok: false };
  const r = path.evaluate();
  return r.confident ? { ok: true, value: r.value } : { ok: false };
}
function literalTruth(path) {
  const v = evalLiteral(path);
  return v.ok ? !!v.value : void 0;
}
function literalNode(value) {
  if (typeof value === "string") return libExports.stringLiteral(value);
  if (typeof value === "boolean") return libExports.booleanLiteral(value);
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) {
    return value < 0 ? libExports.unaryExpression("-", libExports.numericLiteral(-value)) : libExports.numericLiteral(value);
  }
  return null;
}
function foldLiterals(ast, out) {
  traverse(ast, {
    BinaryExpression(path) {
      const v = evalLiteral(path);
      if (!v.ok) return;
      const next = literalNode(v.value);
      if (!next) return;
      record(path, "fold-literals", compactCode(next), out);
      path.replaceWith(next);
      path.skip();
    },
    UnaryExpression(path) {
      if (path.node.operator !== "!") return;
      let value;
      const arg = path.node.argument;
      if (libExports.isArrayExpression(arg) && arg.elements.length === 0 || libExports.isObjectExpression(arg) && arg.properties.length === 0) value = false;
      else if (literalOnly(arg) && !libExports.isBooleanLiteral(arg)) value = literalTruth(path);
      else if (libExports.isUnaryExpression(arg, { operator: "!" }) && libExports.isArrayExpression(arg.argument) && arg.argument.elements.length === 0) value = true;
      if (value === void 0) return;
      const next = libExports.booleanLiteral(value);
      record(path, "boolean-literal", String(value), out);
      path.replaceWith(next);
      path.skip();
    }
  });
}
const VALID_IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const RESERVED = /* @__PURE__ */ new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield"
]);
function staticMembers(ast, out) {
  traverse(ast, {
    MemberExpression(path) {
      const prop = path.node.property;
      if (!path.node.computed || !libExports.isStringLiteral(prop) || !VALID_IDENT.test(prop.value) || RESERVED.has(prop.value)) return;
      const next = libExports.memberExpression(path.node.object, libExports.identifier(prop.value), false);
      record(path, "static-member", compactCode(next), out);
      path.node.computed = false;
      path.node.property = libExports.identifier(prop.value);
    }
  });
}
function radixNumbers(ast, out) {
  traverse(ast, {
    NumericLiteral(path) {
      const raw = path.node.extra?.raw;
      if (!raw || !/^0[xXoObB]/.test(raw)) return;
      record(path, "hex-number", String(path.node.value), out);
      delete path.node.extra;
    }
  });
}
function guardDirectivePrologues(ast) {
  const guard = (body) => {
    for (const stmt of body) {
      if (!libExports.isExpressionStatement(stmt) || !libExports.isStringLiteral(stmt.expression)) break;
      stmt.expression = libExports.parenthesizedExpression(stmt.expression);
    }
  };
  guard(ast.program.body);
  libExports.traverseFast(ast.program, (n) => {
    if (libExports.isFunction(n) && libExports.isBlockStatement(n.body)) guard(n.body.body);
  });
}
function hasHoisted(node) {
  if (!node) return false;
  let found = false;
  libExports.traverseFast(node, (n) => {
    if (libExports.isVariableDeclaration(n) && n.kind === "var" || libExports.isFunctionDeclaration(n)) found = true;
  });
  return found;
}
function needsValueWrap(path, kept, withPresent) {
  const parent = path.parent;
  const member = libExports.isMemberExpression(kept) || libExports.isOptionalMemberExpression(kept);
  const ident = libExports.isIdentifier(kept);
  if ((libExports.isCallExpression(parent) || libExports.isOptionalCallExpression(parent)) && path.key === "callee" || libExports.isTaggedTemplateExpression(parent) && path.key === "tag") {
    return member || ident && (kept.name === "eval" || withPresent);
  }
  if (libExports.isUnaryExpression(parent) && path.key === "argument") {
    if (parent.operator === "delete") return member || ident;
    if (parent.operator === "typeof") return ident;
  }
  return false;
}
function constantBranches(ast, out) {
  let withPresent = false;
  libExports.traverseFast(ast.program, (n) => {
    if (libExports.isWithStatement(n)) withPresent = true;
  });
  traverse(ast, {
    IfStatement(path) {
      const truth = literalTruth(path.get("test"));
      if (truth === void 0) return;
      const kept = truth ? path.node.consequent : path.node.alternate;
      const dropped = truth ? path.node.alternate : path.node.consequent;
      if (hasHoisted(dropped)) return;
      if (kept && !libExports.isBlockStatement(kept) && libExports.isDeclaration(kept)) return;
      record(path, "constant-branch", kept ? compactCode(kept) : "（删除）", out);
      if (kept) path.replaceWith(kept);
      else path.remove();
    },
    ConditionalExpression(path) {
      const truth = literalTruth(path.get("test"));
      if (truth === void 0) return;
      const kept = truth ? path.node.consequent : path.node.alternate;
      const next = needsValueWrap(path, kept, withPresent) ? libExports.sequenceExpression([libExports.numericLiteral(0), kept]) : kept;
      record(path, "constant-branch", compactCode(next), out);
      path.replaceWith(next);
    },
    WhileStatement(path) {
      if (literalTruth(path.get("test")) !== false || hasHoisted(path.node.body)) return;
      record(path, "constant-branch", "（删除）", out);
      path.remove();
    }
  });
}
async function sandboxEval(code) {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    try {
      const win = iframe.contentWindow;
      if (!win) throw new Error("Cannot access iframe contentWindow");
      win.atob = atob;
      win.btoa = btoa;
      win.decodeURIComponent = decodeURIComponent;
      win.encodeURIComponent = encodeURIComponent;
      win.decodeURI = decodeURI;
      win.encodeURI = encodeURI;
      win.escape = escape;
      win.unescape = unescape;
      win.parseInt = parseInt;
      win.parseFloat = parseFloat;
      win.isNaN = isNaN;
      win.isFinite = isFinite;
      win.String = String;
      win.Number = Number;
      win.Boolean = Boolean;
      win.Array = Array;
      win.Object = Object;
      win.Math = Math;
      win.Date = Date;
      win.RegExp = RegExp;
      win.JSON = JSON;
      win.Map = Map;
      win.Set = Set;
      win.Error = Error;
      win.TypeError = TypeError;
      win.RangeError = RangeError;
      win.Uint8Array = Uint8Array;
      win.ArrayBuffer = ArrayBuffer;
      win.TextEncoder = TextEncoder;
      win.TextDecoder = TextDecoder;
      win.console = { log() {
      }, warn() {
      }, error() {
      }, info() {
      }, debug() {
      }, trace() {
      }, dir() {
      }, table() {
      } };
      const result = win.eval(code);
      resolve(result);
    } catch (err) {
      reject(err);
    } finally {
      document.body.removeChild(iframe);
    }
  });
}
window.addEventListener("message", async (event) => {
  const { method, params } = event.data || {};
  const port = event.ports?.[0];
  if (!port || !method) return;
  try {
    if (method === "recover") {
      const opts = {
        useSandbox: true,
        sandboxEval,
        enableObjectMapping: true
      };
      if (params.externalMappings) {
        opts.externalMappings = params.externalMappings;
      }
      const result = await recover(params.code, opts);
      port.postMessage({ result });
    } else if (method === "format") {
      const ast = parseCode(params.code);
      const formatted = generateCodeWithLineOrigins(ast, params.code, { indent: "    " });
      port.postMessage({ result: { code: formatted.code, lineOrigins: formatted.lineOrigins } });
    } else if (method === "restore-view") {
      const view = await buildRestoredView(params.script, params.dryRunResult ?? null);
      port.postMessage({ result: view });
    } else if (method === "apply-verified") {
      const dryRunResult = params.dryRunResult;
      const script = params.script;
      const result = await applyVerifiedReplacements(dryRunResult, script);
      port.postMessage({ result });
    } else {
      throw new Error(`Unknown method: ${method}`);
    }
  } catch (err) {
    port.postMessage({ error: err.message });
  }
});
window.parent.postMessage({ type: "sandbox-ready" }, "*");
