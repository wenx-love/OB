import { _ as _traverse, l as libExports, a as analyzeCallDeterminism, i as isStaticValue, t as traverse$3, r as rec, g as generate, b as traverseWhere, s as someNode, d as detectCryptoConstants, p as parseCode, f as freshScopes, w as walk$1, c as rotationTarget, e as generateCode, h as computeScriptHash, j as getScriptAst, k as findCallPathsAt, m as replacementParentProblem, n as literalTextOf, o as libExports$1, q as evalStringInfo, u as reflectiveIn, v as arrayTableReads, x as itemMayYield, y as memberName, z as isDirectEvalCall, A as trackScopes, B as annotateEvalStrings, C as attachEvalAnnotations, D as writtenGlobals, E as readsFreeGlobal, F as detectInterpreters, G as applySemanticNames, H as fieldValueText, I as addLineNote, J as findingNote, K as interpreterNote, L as handlerNote, M as handlerKindText, N as kindCounts, O as hashCandidates, S as STANDARD_VECTORS, P as generateCodeWithLineOrigins, Q as moveNotesToLineEndMapped, R as aliasPairKey, T as chunkStates } from "./chunks/__vite-browser-external-B9hfLzPR.js";
const traverse$2 = typeof _traverse === "function" ? _traverse : _traverse.default;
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
  traverse$2(ast, {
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
const traverse$1 = typeof _traverse === "function" ? _traverse : _traverse.default;
function transformCalls(ast, code, decoders, mappings) {
  const transforms = [];
  let resolved = 0;
  let skipped = 0;
  traverse$1(ast, {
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
const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;
const RESERVED$2 = /* @__PURE__ */ new Set([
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
  traverse(ast, {
    MemberExpression(path) {
      if (!path.node.computed) return;
      const prop = path.node.property;
      if (!libExports.isStringLiteral(prop)) return;
      if (!VALID_IDENT$1.test(prop.value)) return;
      if (RESERVED$2.has(prop.value)) return;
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
function usesThis$1(node) {
  if (libExports.isThisExpression(node)) return true;
  for (const key of libExports.VISITOR_KEYS[node.type] || []) {
    const value = node[key];
    if (value === null || value === void 0) continue;
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === "object" && usesThis$1(child)) return true;
      }
    } else if (value && typeof value === "object") {
      if (usesThis$1(value)) return true;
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
    const hasThis = usesThis$1(body);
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
  traverse(ast, {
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
  traverse(ast, {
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
    traverse(ast, {
      Identifier(path) {
        if (!inlinedNames.has(path.node.name)) return;
        if (path.parentPath.isFunctionDeclaration() && path.parentPath.node.id === path.node) return;
        if (path.parentPath.isVariableDeclarator() && path.parentPath.node.id === path.node) return;
        if (path.key === "key" || path.key === "property") return;
        stillReferenced.add(path.node.name);
      }
    });
    traverse(ast, {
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
  traverse(ast, {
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
        let propName2 = null;
        if (libExports.isStringLiteral(prop)) {
          propName2 = prop.value;
        } else if (libExports.isIdentifier(prop) && !memberPath.node.computed) {
          propName2 = prop.name;
        }
        if (!propName2) continue;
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
            propMap[propName2] = `${objStr}.${propStr}`;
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
  traverse(ast, {
    MemberExpression(path) {
      const obj = path.node.object;
      if (!libExports.isIdentifier(obj)) return;
      const mapping = objMap.get(obj.name);
      if (!mapping) return;
      const binding = path.scope.getBinding(obj.name);
      if (!binding) return;
      if (binding.constantViolations.length > 0) return;
      const prop = path.node.property;
      let propName2 = null;
      if (libExports.isStringLiteral(prop) && path.node.computed) {
        propName2 = prop.value;
      } else if (libExports.isIdentifier(prop) && !path.node.computed) {
        propName2 = prop.name;
      }
      if (!propName2) return;
      const realValue = mapping.properties[propName2];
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
        original: `${obj.name}.${propName2}`,
        replaced: realValue,
        source: "ast-transform"
      });
      path.replaceWith(replacement);
      count++;
    }
  });
  return { transforms, count };
}
function deadCodeRemoval(ast) {
  const transforms = [];
  let count = 0;
  traverse$3(ast, {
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
  traverse$3(ast, {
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
function at$1(n, from) {
  n.start = from.start;
  n.end = from.end;
  n.loc = from.loc;
  return n;
}
function constantFolding(ast) {
  const transforms = [];
  let count = 0;
  traverse$3(ast, {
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
        path.replaceWith(at$1(libExports.stringLiteral(val), path.node));
        count++;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        transforms.push(rec(path.node, before, String(val)));
        if (val < 0) {
          path.replaceWith(at$1(libExports.unaryExpression("-", at$1(libExports.numericLiteral(-val), path.node)), path.node));
        } else {
          path.replaceWith(at$1(libExports.numericLiteral(val), path.node));
        }
        count++;
      } else if (typeof val === "boolean") {
        transforms.push(rec(path.node, before, String(val)));
        path.replaceWith(at$1(libExports.booleanLiteral(val), path.node));
        count++;
      }
    }
  });
  return { count, transforms };
}
function hexNumericRestore(ast) {
  const transforms = [];
  let count = 0;
  traverse$3(ast, {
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
const WORDS = new Set("add aes all api arg arr asc b64 bin bit buf cat cbc cmd crc cut dec def del des doc ecb enc end err ext fix fmt fns get has hex hub img init ins int key len lib log low mac map max md5 min mix mod new now num obj off opt out pad pay pid pop put pwd raw rc4 ref reg req res rot rsa run sdk seq set sha sig sm2 sm3 sm4 sort str sub sum tag tea tmp top try uid url use utf val var vm web xhr xor zip".split(" "));
function saysNothing(name) {
  if (/(?:^|_)0x[0-9a-f]+$/i.test(name)) return true;
  const s = name.replace(/^[_$]+|[_$]+$/g, "");
  if (/^[oO0qQxX]+$/.test(s) || /^[iIlL1]+$/.test(s)) return true;
  return s.length <= 3 && !WORDS.has(s.toLowerCase());
}
const CORE = { MD5: "md5", "SHA-1": "sha1", "SHA-224": "sha256", "SHA-256": "sha256", "SHA-384": "sha512", "SHA-512": "sha512", SM3: "sm3" };
const BY_NAME = /^(?:hex|b64|str|rstr)?_?(hmac)?_?(md5|sha_?1|sha_?224|sha_?256|sha_?384|sha_?512|sm3|ripemd_?160)$/i;
const SHOWN = { md5: "MD5", sha1: "SHA-1", sha224: "SHA-224", sha256: "SHA-256", sha384: "SHA-384", sha512: "SHA-512", sm3: "SM3", ripemd160: "RIPEMD-160" };
const cap$1 = (s) => s[0].toUpperCase() + s.slice(1);
function byName(name) {
  const m = name ? BY_NAME.exec(name) : null;
  if (!m) return null;
  const algo = m[2].toLowerCase().replace("_", "");
  return m[1] ? { base: "hmac" + cap$1(algo), text: "HMAC-" + SHOWN[algo], hmac: true } : { base: algo, text: SHOWN[algo] };
}
function coreOf(found, all) {
  const init = found.filter((f) => CORE[f.algo] && f.part.startsWith("初始值") && f.status !== "partial");
  const kinds = new Set(init.map((f) => CORE[f.algo]));
  if (kinds.size !== 1) return null;
  const algo = [...kinds][0], body = init[0].fn.body;
  const own = all.filter((f) => CORE[f.algo] === algo && (f.fn?.start === init[0].fn.start || body !== void 0 && f.usedIn?.includes(body)));
  const changed = own.some((f) => f.status === "modified" || f.startsWith !== void 0 || f.shifts !== void 0);
  return changed ? { base: algo + "Modified", text: "改过的 " + SHOWN[algo] } : { base: algo, text: SHOWN[algo] };
}
function nameDigestFunctions(ast, all, tools) {
  const known = /* @__PURE__ */ new Map();
  const todo = [];
  const learn = (b, d) => {
    if (!known.has(b)) {
      known.set(b, d);
      todo.push(b);
    }
  };
  const give = (b, name, fact) => {
    if (saysNothing(b.identifier.name)) tools.record(b, name, fact);
  };
  const byFn = /* @__PURE__ */ new Map();
  for (const f of all) if (f.fn && CORE[f.algo]) byFn.set(f.fn.start, [...byFn.get(f.fn.start) ?? [], f]);
  const cores = /* @__PURE__ */ new Map();
  for (const [start, fs] of byFn) {
    const d = coreOf(fs, all);
    if (d) cores.set(start, d);
  }
  if (cores.size) traverseWhere(ast, (n) => libExports.isFunction(n) && typeof n.start === "number" && cores.has(n.start), {
    Function(p) {
      const d = cores.get(p.node.start ?? -1), b = d && tools.bindingOf(p);
      if (!d || !b) return;
      const fact = "函数体里有 " + d.text.replace("改过的 ", "") + " 的初始值" + (d.base.endsWith("Modified") ? "，和标准的不一样（改过的）" : "");
      let state = false;
      p.traverse({ Function(q) {
        if (!q.isArrowFunctionExpression()) q.skip();
      }, ThisExpression(q) {
        if (q.parentPath?.isMemberExpression() && q.parentPath.parentPath?.isAssignmentExpression()) state = true;
      } });
      if (state) {
        give(b, cap$1(d.base) + "Hasher", fact);
        return;
      }
      learn(b, d);
      give(b, d.base.endsWith("Modified") ? d.base : d.base + "Hash", fact);
    }
  });
  const digestOf = (p) => {
    const n = p.node;
    if (!libExports.isCallExpression(n) && !libExports.isOptionalCallExpression(n)) return null;
    const b = libExports.isIdentifier(n.callee) ? p.scope.getBinding(n.callee.name) : void 0;
    return (b && known.get(b)) ?? (n.arguments.length && !libExports.isImport(n.callee) && !libExports.isSuper(n.callee) ? byName(tools.lastName(n.callee)) : null);
  };
  const seen = /* @__PURE__ */ new Set();
  const wrap = (call) => {
    const d = digestOf(call);
    if (!d || seen.has(call.node)) return;
    seen.add(call.node);
    const w = tools.returning(call);
    if (!w || known.has(w)) return;
    const fn = call.getFunctionParent();
    let inner = null, callback = false, built = !!d.hmac;
    for (const a of call.get("arguments")) {
      const look = (q) => {
        const n = q.node;
        if (libExports.isFunction(n)) return;
        if (libExports.isCallExpression(n) || libExports.isOptionalCallExpression(n)) {
          const name = libExports.isExpression(n.callee) ? tools.lastName(n.callee) : null, cb = libExports.isIdentifier(n.callee) ? q.scope.getBinding(n.callee.name) : void 0;
          inner ??= digestOf(q);
          if (cb?.kind === "param" && cb.scope === fn.scope) callback = true;
          else if (!name || !tools.converts(name)) built = true;
        } else if (libExports.isBinaryExpression(n, { operator: "+" }) || libExports.isTemplateLiteral(n) && n.expressions.length > 0 || libExports.isObjectExpression(n) || libExports.isArrayExpression(n)) built = true;
        for (const k of libExports.VISITOR_KEYS[n.type] ?? []) for (const c of [q.get(k)].flat()) if (c.node) look(c);
      };
      look(a);
    }
    const from = inner;
    learn(w, { base: d.base, text: d.text, hmac: d.hmac });
    if (from) give(w, d.base + "Of" + cap$1(from.base), "返回 " + d.text + " 的结果，消息先算过一次 " + from.text);
    else if (callback) give(w, d.base + "OfCallback", "返回 " + d.text + " 的结果，消息先交给传进来的函数处理");
    else if (built) give(w, d.base + "Sign", "拼好消息，返回它的 " + d.text + " 结果");
    else give(w, d.base + "Hash", "返回 " + d.text + " 的结果");
  };
  const named = [];
  traverseWhere(ast, (n) => (n.type === "CallExpression" || n.type === "OptionalCallExpression") && n.arguments.length > 0 && !!byName(tools.lastName(n.callee)), {
    "CallExpression|OptionalCallExpression"(p) {
      if (libExports.isExpression(p.node.callee) && byName(tools.lastName(p.node.callee))) named.push(p);
    }
  });
  const drain = () => {
    for (let k = 0; todo.length && k < 200; k++) {
      const b = todo.shift();
      for (const r of b.referencePaths) if (r.parentPath && (r.parentPath.isCallExpression() || r.parentPath.isOptionalCallExpression()) && r.key === "callee") wrap(r.parentPath);
    }
  };
  drain();
  for (const p of named) wrap(p);
  drain();
}
const CIPHERS$1 = /* @__PURE__ */ new Set(["AES", "DES", "TripleDES", "RC4", "Rabbit", "RabbitLegacy", "SM4"]);
const HASHES = /* @__PURE__ */ new Set(["MD5", "SHA1", "SHA224", "SHA256", "SHA384", "SHA512", "SHA3", "RIPEMD160"]);
const ENC_SUFFIX = { Utf8: "Text", Latin1: "Text", Utf16: "Text", Utf16LE: "Text", Hex: "Hex", Base64: "Base64", Base64url: "Base64url" };
const KEY_ZH = { publicKey: "公钥", privateKey: "私钥" };
const SUFFIX_ZH = { Pem: "（PEM 文本）", Der: "（DER 字节）", Jwk: "（JWK）", Hex: "（十六进制）" };
const sourceFact = (what, role, suffix) => what + " 解析前的" + KEY_ZH[role] + (SUFFIX_ZH[suffix] ?? "");
const KEY_PARTS = [["modulus", "模 n"], ["publicExponent", "公钥指数 e"], ["privateExponent", "私钥指数 d"], ["prime1", "素数 p"], ["prime2", "素数 q"], ["exponent1", "d mod (p-1)"], ["exponent2", "d mod (q-1)"], ["coefficient", "q 对 p 的逆元"]];
const CRYPT_METH = /* @__PURE__ */ new Set(["encrypt", "decrypt", "encryptLong", "decryptLong"]);
const OTHER_ALGO = /sm2|sm3|sm4|ecc|ecies|ecdsa|ecdh|eddsa|ed25519|x25519|secp|elgamal|paillier/i;
const CONVERT = /^(?:String|btoa|atob|escape|unescape|(?:en|de)codeURI(?:Component)?|fromCharCode|stringify|parse|(?:en|de)code(?:64|Utf8|Base64)|base64_?(?:en|de)code|linebrk)$|(?:2|to)_?(?:b64|base64|hex|str|string|utf_?8|text)$/i;
const SAME_VALUE = /* @__PURE__ */ new Set(["toString", "toUpperCase", "toLowerCase", "trim", "replace", "catch", "finally"]);
const otherAlgo = (made) => !!made && OTHER_ALGO.test(made[made.length - 1] ?? "");
function pathOf(n) {
  if (libExports.isIdentifier(n)) return n.name;
  if (libExports.isMemberExpression(n)) {
    const o = pathOf(n.object);
    const p = !n.computed && libExports.isIdentifier(n.property) ? n.property.name : libExports.isStringLiteral(n.property) ? n.property.value : null;
    return o && p ? o + "." + p : null;
  }
  return null;
}
function rootOf(n) {
  let x = n;
  while (libExports.isMemberExpression(x)) x = x.object;
  return libExports.isIdentifier(x) ? x : null;
}
function globalRoot(p, name) {
  const b = p.scope.getBinding(name);
  return !b || b.scope.path.isProgram();
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function isFixedBinding(b) {
  if (!b.constant || b.kind === "param" || b.scope.path.isProgram()) return false;
  const fn = b.scope.getFunctionParent()?.path;
  if (!fn) return false;
  const p = fn.parentPath;
  const iife = p?.isCallExpression() && p.node.callee === fn.node || p?.isMemberExpression() && p.node.object === fn.node && libExports.isIdentifier(p.node.property) && ["call", "apply"].includes(p.node.property.name) && p.parentPath?.isCallExpression() && p.parentPath.node.callee === p.node;
  if (!iife) return false;
  return !evalMayWrite(b.scope.block, b.identifier.name);
}
const evalScanCache = /* @__PURE__ */ new WeakMap();
function evalMayWrite(block, name) {
  let r = evalScanCache.get(block);
  if (!r) {
    const res = { unknown: false, written: /* @__PURE__ */ new Set() };
    libExports.traverseFast(block, (n) => {
      if (res.unknown) return;
      if (libExports.isWithStatement(n)) {
        res.unknown = true;
        return;
      }
      if (!libExports.isCallExpression(n) || !libExports.isIdentifier(n.callee, { name: "eval" })) return;
      if (n.arguments.length !== 1 || !libExports.isStringLiteral(n.arguments[0])) {
        res.unknown = true;
        return;
      }
      let inner;
      try {
        inner = parseCode(n.arguments[0].value);
      } catch {
        res.unknown = true;
        return;
      }
      traverse$3(inner, {
        Program(q) {
          for (const [k, ib] of Object.entries(q.scope.bindings)) if (ib.kind === "var" || ib.kind === "hoisted") res.written.add(k);
        },
        WithStatement() {
          res.unknown = true;
        },
        CallExpression(q) {
          if (libExports.isIdentifier(q.node.callee, { name: "eval" })) res.unknown = true;
        },
        "AssignmentExpression|UpdateExpression"(q) {
          const target = q.isAssignmentExpression() ? q.node.left : q.node.argument;
          for (const k of Object.keys(libExports.getBindingIdentifiers(target))) {
            const ib = q.scope.getBinding(k);
            if (!ib || ib.scope.path.isProgram()) res.written.add(k);
          }
        }
      });
    });
    r = res;
    evalScanCache.set(block, r);
  }
  return r.unknown || r.written.has(name);
}
function apiRoleNames(ast, toOriginal, constants = detectCryptoConstants(ast)) {
  const got = /* @__PURE__ */ new Map();
  const record2 = (b, name, fact) => {
    let e = got.get(b);
    if (!e) {
      e = { names: /* @__PURE__ */ new Set(), facts: [] };
      got.set(b, e);
    }
    e.names.add(name);
    if (!e.facts.includes(fact)) e.facts.push(fact);
  };
  const definition = (b) => {
    if (b.path.isVariableDeclarator()) {
      const init = b.path.get("init");
      if (init.node && b.constantViolations.length === 0) return init;
      if (!init.node && b.constantViolations.length === 1) {
        const v = b.constantViolations[0];
        if (v.isAssignmentExpression({ operator: "=" })) return v.get("right");
      }
    }
    return null;
  };
  const namesOf = (p, n, depth = 0) => {
    const props = [];
    let x = n;
    while (libExports.isMemberExpression(x) || libExports.isOptionalMemberExpression(x)) {
      const k = !x.computed && libExports.isIdentifier(x.property) ? x.property.name : libExports.isStringLiteral(x.property) ? x.property.value : null;
      if (k === null) return null;
      props.unshift(k);
      x = x.object;
    }
    if (libExports.isThisExpression(x)) return ["this", ...props];
    if (!libExports.isIdentifier(x)) return props;
    const b = depth < 2 && props.length ? p.scope.getBinding(x.name) : void 0;
    const d = b ? definition(b) : null;
    const alias = d && (d.isMemberExpression() || d.isOptionalMemberExpression()) ? namesOf(d, d.node, depth + 1) : null;
    return [...alias ?? [x.name], ...props];
  };
  const endsWith = (ns, tail) => ns.length >= tail.length && tail.every((s, i) => ns[ns.length - tail.length + i] === s);
  const algName = (n) => {
    if (libExports.isStringLiteral(n)) return n.value;
    if (!libExports.isObjectExpression(n)) return null;
    for (const p of n.properties) if (libExports.isObjectProperty(p) && !p.computed && (libExports.isIdentifier(p.key, { name: "name" }) || libExports.isStringLiteral(p.key, { value: "name" })) && libExports.isStringLiteral(p.value)) return p.value.value;
    return null;
  };
  const importRole = (call) => {
    const [f, , alg, , use] = call.node.arguments;
    if (!libExports.isStringLiteral(f)) return null;
    if (f.value === "spki") return { role: "publicKey", suffix: "Der" };
    if (f.value === "pkcs8") return { role: "privateKey", suffix: "Der" };
    if (f.value !== "jwk" || !/^(RSA|EC)/i.test(algName(alg) ?? "") || !libExports.isArrayExpression(use)) return null;
    const us = use.elements.map((e) => libExports.isStringLiteral(e) ? e.value : "");
    const pub = us.some((u) => ["encrypt", "verify", "wrapKey"].includes(u));
    const pri = us.some((u) => ["decrypt", "sign", "unwrapKey", "deriveKey", "deriveBits"].includes(u));
    return pub === pri ? null : { role: pub ? "publicKey" : "privateKey", suffix: "Jwk" };
  };
  const keySource = (call) => {
    if (!call.isCallExpression()) return null;
    const ns = namesOf(call, call.node.callee);
    if (!ns) return null;
    if (endsWith(ns, ["KEYUTIL", "getKey"])) {
      const ht = call.node.arguments[2];
      if (libExports.isStringLiteral(ht)) return /prv$/.test(ht.value) ? { role: "privateKey", arg: 0, suffix: "Hex", what: "KEYUTIL.getKey" } : /pub$/.test(ht.value) ? { role: "publicKey", arg: 0, suffix: "Hex", what: "KEYUTIL.getKey" } : null;
      return { role: null, arg: 0, suffix: "Pem", what: "KEYUTIL.getKey" };
    }
    if (endsWith(ns, ["pki", "setRsaPublicKey"]) || endsWith(ns, ["pki", "rsa", "setPublicKey"])) return { role: "publicKey", arg: -1, suffix: "", what: "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join(".") };
    if (endsWith(ns, ["pki", "setRsaPrivateKey"]) || endsWith(ns, ["pki", "rsa", "setPrivateKey"])) return { role: "privateKey", arg: -1, suffix: "", what: "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join(".") };
    if (endsWith(ns, ["pki", "publicKeyFromPem"])) return { role: "publicKey", arg: 0, suffix: "Pem", what: "forge.pki.publicKeyFromPem" };
    if (endsWith(ns, ["pki", "privateKeyFromPem"])) return { role: "privateKey", arg: 0, suffix: "Pem", what: "forge.pki.privateKeyFromPem" };
    if (endsWith(ns, ["crypto", "subtle", "importKey"])) {
      const r = importRole(call);
      return r ? { role: r.role, arg: 1, suffix: r.suffix, what: "crypto.subtle.importKey" } : null;
    }
    return null;
  };
  const pemRole = (p, depth = 0) => {
    if (!p?.node || depth > 6) return null;
    const pieces = [];
    const lit = (n) => {
      if (libExports.isStringLiteral(n)) {
        pieces.push(n.value);
        return true;
      }
      if (libExports.isTemplateLiteral(n)) {
        for (const q of n.quasis) pieces.push(q.value.cooked ?? q.value.raw);
        return true;
      }
      if (libExports.isBinaryExpression(n, { operator: "+" })) {
        const a = lit(n.left), b = lit(n.right);
        return a || b;
      }
      return false;
    };
    if (lit(p.node)) {
      const m = /-----BEGIN ([A-Z0-9 ]+)-----/.exec(pieces.join(String.fromCharCode(0)));
      if (!m) return null;
      return /(^| )PUBLIC KEY$/.test(m[1]) ? "publicKey" : /(^| )PRIVATE KEY$/.test(m[1]) ? "privateKey" : /CERTIFICATE$/.test(m[1]) ? "certificate" : "other";
    }
    if (p.isIdentifier()) {
      const b = p.scope.getBinding(p.node.name);
      const d = b ? definition(b) : null;
      return d ? pemRole(d, depth + 1) : null;
    }
    if (p.isAwaitExpression()) return pemRole(p.get("argument"), depth + 1);
    if (p.isCallExpression()) {
      const ks = keySource(p);
      return ks && ks.arg >= 0 ? pemRole(p.get("arguments." + ks.arg), depth + 1) : null;
    }
    return null;
  };
  const parsedKey = (p, depth = 0) => {
    if (!p?.node || depth > 6) return false;
    if (p.isIdentifier()) {
      const b = p.scope.getBinding(p.node.name);
      const d = b ? definition(b) : null;
      return !!d && parsedKey(d, depth + 1);
    }
    if (p.isAwaitExpression()) return parsedKey(p.get("argument"), depth + 1);
    return p.isCallExpression() && !!keySource(p);
  };
  const keyOk = (p, role, obj = false) => {
    const r = pemRole(p);
    return r === null || r === role || obj && role === "publicKey" && r === "certificate";
  };
  const give = (path, role, fact, depth = 0, seen = /* @__PURE__ */ new Set()) => {
    if (depth > 8 || !path.node) return;
    const keyRole = /^publicKey/.test(role) ? "publicKey" : /^privateKey/.test(role) ? "privateKey" : null;
    if (keyRole && role !== keyRole && !path.isCallExpression() && !path.isAwaitExpression()) {
      const r = pemRole(path);
      if (r === "certificate" && keyRole === "publicKey" && role.endsWith("Pem")) {
        give(path, "certificatePem", fact.replace("公钥（PEM 文本）", "证书（PEM 文本，里面带着公钥）"), depth + 1, seen);
        return;
      }
      if (r !== null && r !== keyRole) return;
    } else if (keyRole && !keyOk(path, keyRole, parsedKey(path))) return;
    if (path.isIdentifier()) {
      const b = path.scope.getBinding(path.node.name);
      if (!b || seen.has(b)) return;
      seen.add(b);
      const def = definition(b);
      if (def && def.isCallExpression() && pathOf(def.node.callee) === "CryptoJS.lib.CipherParams.create" && role === "ciphertext") {
        record2(b, "cipherParams", fact + "（由 CryptoJS.lib.CipherParams.create 包装的密文）");
        give(def, role, fact, depth + 1, seen);
        return;
      }
      let extra = "";
      if (/^(key|iv)/.test(role) && b.constant && b.kind !== "param" && !b.scope.path.isProgram()) {
        const useFn = path.getFunctionParent();
        const local = !!useFn && b.scope.getFunctionParent() === useFn.scope;
        if (!local && isFixedBinding(b)) extra = "；外层变量，从未重新赋值，固定不变";
        else if (def && def.isCallExpression()) {
          const a0 = def.node.arguments[0];
          const src = libExports.isIdentifier(a0) ? def.scope.getBinding(a0.name) : void 0;
          if (src && isFixedBinding(src) && src.scope.getFunctionParent() !== useFn.scope) extra = "；由固定不变的 " + a0.name + "（外层变量）转换而来，每次调用都一样";
        }
      }
      record2(b, role, fact + extra);
      if (def) give(def, role, fact, depth + 1, seen);
      return;
    }
    if (path.isAwaitExpression()) {
      give(path.get("argument"), role, fact, depth + 1, seen);
      return;
    }
    if (path.isCallExpression() && (role === "publicKey" || role === "privateKey")) {
      const ks = keySource(path);
      if (!ks || ks.arg < 0 || ks.role !== null && ks.role !== role) return;
      const a = path.get("arguments." + ks.arg);
      if (!a?.node) return;
      const ab = a.isIdentifier() ? a.scope.getBinding(a.node.name) : void 0;
      if (ks.suffix === "Pem" && (a.isObjectExpression() || ab && definition(ab)?.isObjectExpression())) return;
      give(a, role + ks.suffix, sourceFact(ks.what, role, ks.suffix), depth + 1, seen);
      return;
    }
    if (path.isCallExpression()) {
      const cp = pathOf(path.node.callee);
      const root = rootOf(path.node.callee);
      if (!cp || !root || root.name !== "CryptoJS" || !globalRoot(path, "CryptoJS")) return;
      const arg0 = path.get("arguments.0");
      let m = /^CryptoJS\.enc\.(\w+)\.parse$/.exec(cp);
      if (m && ENC_SUFFIX[m[1]]) {
        give(arg0, role + (ENC_SUFFIX[m[1]] === "Text" && /text$/i.test(role) ? "Str" : ENC_SUFFIX[m[1]]), fact + " 经 " + cp + " 转换前的" + (ENC_SUFFIX[m[1]] === "Text" ? "文本" : " " + m[1] + " 串"), depth + 1, seen);
        return;
      }
      m = /^CryptoJS\.enc\.(\w+)\.stringify$/.exec(cp);
      if (m && ENC_SUFFIX[m[1]]) {
        const suf = ENC_SUFFIX[m[1]];
        give(arg0, role.endsWith(suf) ? role.slice(0, -suf.length) : role, fact, depth + 1, seen);
        return;
      }
      if (cp === "CryptoJS.lib.CipherParams.create" && role === "ciphertext") {
        const obj = arg0;
        if (obj && obj.isObjectExpression()) {
          for (const prop of obj.get("properties")) {
            if (!prop.isObjectProperty()) continue;
            const k = libExports.isIdentifier(prop.node.key) ? prop.node.key.name : libExports.isStringLiteral(prop.node.key) ? prop.node.key.value : "";
            if (k === "ciphertext" || k === "iv" || k === "key" || k === "salt") give(prop.get("value"), k, fact.replace(/ 的[^的]*$/, "") + " 的" + (k === "ciphertext" ? "密文" : " " + k) + "（CipherParams 里的 " + k + "）", depth + 1, seen);
          }
        }
      }
    }
  };
  const resultTarget = (call) => {
    let c = call;
    const par = c.parentPath;
    if (par?.isMemberExpression() && par.node.object === c.node && libExports.isIdentifier(par.node.property, { name: "toString" }) && par.parentPath?.isCallExpression()) c = par.parentPath;
    const p = c.parentPath;
    if (p?.isVariableDeclarator() && p.node.init === c.node && libExports.isIdentifier(p.node.id)) return p.get("id");
    if (p?.isAssignmentExpression({ operator: "=" }) && p.node.right === c.node && libExports.isIdentifier(p.node.left)) return p.get("left");
    return null;
  };
  const giveResult = (call, name, fact) => {
    const tgt = resultTarget(call);
    if (!tgt) return;
    const b = tgt.scope.getBinding(tgt.node.name);
    if (b) record2(b, name, fact);
  };
  const nameFunction = (call, fname, fact) => {
    const b = returning(call);
    if (b) record2(b, fname, fact);
  };
  const bindingOf = (fn) => {
    const p = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) {
      const b = fn.scope.parent?.getBinding(fn.node.id.name);
      return b?.path.node === fn.node && b.constantViolations.length === 0 ? b : void 0;
    }
    if (p?.isVariableDeclarator() && libExports.isIdentifier(p.node.id)) {
      const b = p.scope.getBinding(p.node.id.name);
      return b && b.constantViolations.length === 0 ? b : void 0;
    }
    if (p?.isAssignmentExpression({ operator: "=" }) && libExports.isIdentifier(p.node.left)) {
      const b = p.scope.getBinding(p.node.left.name);
      if (b && definition(b)?.node === fn.node) return b;
    }
    return void 0;
  };
  const returning = (call, depth = 0) => {
    const fn = call.getFunctionParent();
    if (!fn || depth > 3) return void 0;
    const tgt = resultTarget(call);
    const result = tgt ? tgt.scope.getBinding(tgt.node.name) : void 0;
    const rets = returnsOf(fn);
    const kinds = rets.map((r) => valueKind(r, { call: call.node, given: new Set(result ? [result] : []), seen: /* @__PURE__ */ new Set() }));
    const body = fn.node.body;
    const last = libExports.isBlockStatement(body) ? body.body[body.body.length - 1] : null;
    const atEnd = libExports.isReturnStatement(last) && rets.some((r, i) => r.node === last.argument && kinds[i] === "result");
    if (!atEnd && together(kinds) !== "result") return void 0;
    const b = bindingOf(fn), p = fn.parentPath;
    if (b) return b;
    return p?.isCallExpression() && p.node.arguments[0] === fn.node && lastName2(p.node.callee) === "then" ? returning(p, depth + 1) : void 0;
  };
  function together(ks) {
    return ks.includes("other") ? "other" : ks.includes("result") ? "result" : "plain";
  }
  function returnsOf(fn) {
    const body = fn.get("body");
    if (!body.isBlockStatement()) return [body];
    const out2 = [];
    body.traverse({ Function(q) {
      q.skip();
    }, ReturnStatement(q) {
      if (q.node.argument) out2.push(q.get("argument"));
    } });
    return out2;
  }
  function lastName2(n) {
    if (libExports.isIdentifier(n)) return n.name;
    if (!libExports.isMemberExpression(n) && !libExports.isOptionalMemberExpression(n)) return null;
    return !n.computed && libExports.isIdentifier(n.property) ? n.property.name : libExports.isStringLiteral(n.property) ? n.property.value : null;
  }
  function valueKind(p, tr) {
    const n = p.node;
    if (!n) return "plain";
    if (n === tr.call) return "result";
    const at2 = (k) => valueKind(p.get(k), tr);
    if (libExports.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b) return "plain";
      if (tr.given.has(b)) return "result";
      if (tr.seen.has(b) || !b.path.isVariableDeclarator() || b.scope.getFunctionParent() !== p.scope.getFunctionParent()) return "plain";
      tr.seen.add(b);
      const from = [valueKind(b.path.get("init"), tr)];
      for (const v of b.constantViolations) from.push(v.isAssignmentExpression() && libExports.isIdentifier(v.node.left) ? valueKind(v.get("right"), tr) : "other");
      tr.seen.delete(b);
      return together(from);
    }
    if (libExports.isSequenceExpression(n)) return at2("expressions." + (n.expressions.length - 1));
    if (libExports.isAssignmentExpression(n)) return n.operator === "=" || n.operator === "+=" ? at2("right") : "other";
    if (libExports.isAwaitExpression(n) || libExports.isSpreadElement(n)) return at2("argument");
    if (libExports.isConditionalExpression(n)) return together([at2("consequent"), at2("alternate")]);
    if (libExports.isLogicalExpression(n)) return n.operator === "&&" ? at2("right") : together([at2("left"), at2("right")]);
    if (libExports.isBinaryExpression(n, { operator: "+" })) return together([at2("left"), at2("right")]);
    if (libExports.isTemplateLiteral(n)) return together(n.expressions.map((_, i) => at2("expressions." + i)));
    if (libExports.isMemberExpression(n) && lastName2(n) === "ciphertext") return at2("object");
    if (libExports.isNewExpression(n) && libExports.isIdentifier(n.callee, { name: "Uint8Array" })) return at2("arguments.0");
    if (libExports.isCallExpression(n) || libExports.isOptionalCallExpression(n)) {
      const name = lastName2(n.callee) ?? "";
      if (libExports.isMemberExpression(n.callee) || libExports.isOptionalMemberExpression(n.callee)) {
        const recv = () => at2("callee.object");
        if (SAME_VALUE.has(name) && recv() === "result") return "result";
        if (name === "apply" && CONVERT.test(lastName2(n.callee.object) ?? "")) return at2("arguments.1");
        if (name === "then") {
          const f = p.get("arguments.0"), param = f?.isFunction() ? f.get("params.0") : null;
          const pb = param?.isIdentifier() ? f.scope.getBinding(param.node.name) : void 0;
          if (!pb || recv() !== "result") return "other";
          return together(returnsOf(f).map((r) => valueKind(r, { ...tr, given: /* @__PURE__ */ new Set([...tr.given, pb]) })));
        }
      }
      return CONVERT.test(name) && n.arguments.length ? at2("arguments.0") : "other";
    }
    return someNode(n, (x) => x.type === "CallExpression" || x.type === "OptionalCallExpression" || x.type === "NewExpression" || x.type === "TaggedTemplateExpression") ? "other" : "plain";
  }
  const nameRsa = (call, enc, what) => nameFunction(call, enc ? "rsaEncrypt" : "rsaDecrypt", "函数体里用 " + what + " 做 RSA " + (enc ? "加密" : "解密") + "并返回它的结果");
  const jsencrypt = someNode(ast, (n) => n.type === "Identifier" && n.name === "JSEncrypt");
  traverseWhere(ast, (n) => n.type === "CallExpression" && libExports.isMemberExpression(n.callee) && (jsencrypt || rootOf(n.callee)?.name === "CryptoJS"), {
    CallExpression(q) {
      const cp = pathOf(q.node.callee);
      if (!cp) return;
      const root = rootOf(q.node.callee);
      if (!root) return;
      const args = q.get("arguments");
      if (root.name === "CryptoJS" && globalRoot(q, "CryptoJS")) {
        let m = /^CryptoJS\.(\w+)\.(encrypt|decrypt)$/.exec(cp);
        if (m && CIPHERS$1.has(m[1])) {
          const op = m[2];
          if (args[0]) give(args[0], op === "encrypt" ? "plaintext" : "ciphertext", cp + " 的" + (op === "encrypt" ? "明文" : "密文") + "（第 1 个参数）");
          if (args[1]) give(args[1], "key", cp + " 的 key（第 2 个参数）");
          const cfg = args[2];
          if (cfg && cfg.isObjectExpression()) {
            for (const prop of cfg.get("properties")) {
              if (prop.isObjectProperty() && (libExports.isIdentifier(prop.node.key, { name: "iv" }) || libExports.isStringLiteral(prop.node.key, { value: "iv" }))) give(prop.get("value"), "iv", cp + " 的 iv（配置 iv）");
            }
          }
          giveResult(q, op === "encrypt" ? "encrypted" : "decrypted", cp + " 的结果（" + (op === "encrypt" ? "密文" : "解密后的明文") + "）");
          nameFunction(q, m[1].toLowerCase() + cap(op), "函数体里调用 " + cp + " 并返回它的结果");
          return;
        }
        m = /^CryptoJS\.(Hmac)?(\w+)$/.exec(cp);
        if (m && HASHES.has(m[2])) {
          if (args[0]) give(args[0], "message", cp + " 的输入（第 1 个参数）");
          if (m[1] && args[1]) give(args[1], "hmacKey", cp + " 的密钥（第 2 个参数）");
          giveResult(q, m[1] ? "hmac" : m[2].toLowerCase() + "Hash", cp + " 的结果");
          return;
        }
        if (cp === "CryptoJS.PBKDF2") {
          if (args[0]) give(args[0], "password", cp + " 的口令（第 1 个参数）");
          if (args[1]) give(args[1], "salt", cp + " 的盐（第 2 个参数）");
          giveResult(q, "derivedKey", cp + " 的结果（派生出的密钥）");
        }
        return;
      }
      const callee = q.node.callee;
      if (libExports.isMemberExpression(callee) && libExports.isIdentifier(callee.object) && !callee.computed && libExports.isIdentifier(callee.property)) {
        const ib = q.scope.getBinding(callee.object.name);
        const def = ib ? definition(ib) : null;
        if (!def || !def.isNewExpression() || !libExports.isIdentifier(def.node.callee, { name: "JSEncrypt" }) || !globalRoot(def, "JSEncrypt")) return;
        const meth = callee.property.name;
        if (ib) record2(ib, "rsa", "new JSEncrypt() 的实例");
        if (meth === "setPublicKey" && args[0]) give(args[0], "publicKey", "JSEncrypt.setPublicKey 的公钥");
        if (meth === "setPrivateKey" && args[0]) give(args[0], "privateKey", "JSEncrypt.setPrivateKey 的私钥");
        if (CRYPT_METH.has(meth)) {
          const enc = meth.startsWith("encrypt"), what = "JSEncrypt." + meth;
          if (args[0]) give(args[0], enc ? "plaintext" : "ciphertext", what + " 的" + (enc ? "明文" : "密文"));
          giveResult(q, enc ? "encrypted" : "decrypted", what + " 的结果" + (enc ? "（RSA 密文）" : ""));
          nameRsa(q, enc, what);
        }
      }
    }
  });
  rsaRoles();
  function rsaRoles() {
    const giveTo = (call, name, fact) => {
      let tgt = resultTarget(call);
      const p = call.parentPath;
      if (!tgt && p?.isAwaitExpression()) {
        const pp = p.parentPath;
        if (pp?.isVariableDeclarator() && pp.node.init === p.node && libExports.isIdentifier(pp.node.id)) tgt = pp.get("id");
        else if (pp?.isAssignmentExpression({ operator: "=" }) && pp.node.right === p.node && libExports.isIdentifier(pp.node.left)) tgt = pp.get("left");
      } else if (!tgt && p?.isMemberExpression() && p.node.object === call.node && libExports.isIdentifier(p.node.property, { name: "then" }) && p.parentPath?.isCallExpression() && p.parentPath.node.callee === p.node) {
        const f = p.parentPath.get("arguments.0");
        const ps = f?.isFunction() ? f.get("params") : [];
        if (ps[0]?.isIdentifier()) tgt = ps[0];
      }
      if (!tgt) return;
      const b = tgt.scope.getBinding(tgt.node.name);
      if (b) record2(b, name, fact);
    };
    const parts = (args, n, what) => args.slice(0, n).forEach((a, i) => give(a, KEY_PARTS[i][0], what + " 的第 " + (i + 1) + " 个参数（" + KEY_PARTS[i][1] + "）"));
    const crypt = (u, what, rsa) => {
      const enc = u.meth.startsWith("encrypt");
      if (u.args[0]) give(u.args[0], enc ? "plaintext" : "ciphertext", what + "." + u.meth + " 的" + (enc ? "明文" : "密文"));
      giveTo(u.q, enc ? "encrypted" : "decrypted", what + "." + u.meth + " 的结果");
      if (rsa) nameRsa(u.q, enc, what + "." + u.meth);
    };
    const ids = /* @__PURE__ */ new Map();
    const idOf = (b) => {
      let id2 = ids.get(b);
      if (id2 === void 0) {
        id2 = ids.size;
        ids.set(b, id2);
      }
      return id2;
    };
    const ctorKey = (p, n) => {
      if (libExports.isIdentifier(n)) {
        const b = p.scope.getBinding(n.name);
        return b ? "c" + idOf(b) : "cg:" + n.name;
      }
      const ns = namesOf(p, n);
      return ns ? "cn:" + ns.join(".") : null;
    };
    const protoOf = (n) => libExports.isMemberExpression(n) && !n.computed && libExports.isIdentifier(n.property, { name: "prototype" }) ? n.object : null;
    const owners = /* @__PURE__ */ new Map();
    const thisOwner = (p) => {
      let fn = p.getFunctionParent();
      while (fn?.isArrowFunctionExpression()) fn = fn.getFunctionParent();
      let o = fn?.node ?? p.scope.getProgramParent().block;
      const fp = fn?.parentPath;
      const obj = fn?.isObjectMethod() ? fp : fn && fp?.isObjectProperty() && fp.parentPath?.isObjectExpression() ? fp.parentPath : null;
      if (fn?.isClassMethod() || fn?.isClassPrivateMethod()) o = fp.parentPath.node;
      else if (obj) {
        o = obj.node;
        const as = obj.parentPath;
        const x = as?.isAssignmentExpression({ operator: "=" }) && as.node.right === obj.node ? protoOf(as.node.left) : null;
        if (x) o = ctorKey(as, x) ?? o;
      } else if (fp?.isAssignmentExpression({ operator: "=" }) && fp.node.right === fn.node && libExports.isMemberExpression(fp.node.left)) {
        const x = protoOf(fp.node.left.object);
        if (x) o = ctorKey(fp, x) ?? o;
      } else if (fn?.isFunctionDeclaration() && fn.node.id) o = ctorKey(fp, fn.node.id) ?? o;
      else if (fn?.isFunctionExpression() && fp?.isVariableDeclarator() && libExports.isIdentifier(fp.node.id)) o = ctorKey(fp, fp.node.id) ?? o;
      let id2 = owners.get(o);
      if (id2 === void 0) {
        id2 = owners.size;
        owners.set(o, id2);
      }
      return id2;
    };
    const recvKey = (r) => {
      const ns = namesOf(r, r.node);
      if (!ns) return null;
      let x = r.node;
      while (libExports.isMemberExpression(x) || libExports.isOptionalMemberExpression(x)) x = x.object;
      if (libExports.isThisExpression(x)) return "this" + thisOwner(r) + "." + ns.slice(1).join(".");
      if (!libExports.isIdentifier(x)) return null;
      const b = r.scope.getBinding(x.name);
      if (!b) return "g:" + x.name + (ns.length > 1 ? "." + ns.slice(1).join(".") : "");
      const id2 = idOf(b);
      let rest = "";
      for (let y = r.node; libExports.isMemberExpression(y) || libExports.isOptionalMemberExpression(y); y = y.object) rest = "." + (libExports.isIdentifier(y.property) && !y.computed ? y.property.name : y.property.value) + rest;
      return "b" + id2 + rest;
    };
    const GROUP = /* @__PURE__ */ new Set([...CRYPT_METH, "setPublicKey", "setPrivateKey", "setPublic", "setPrivate", "setPrivateEx", "init", "sign", "verify", "signString", "verifyString"]);
    const SINGLE = /* @__PURE__ */ new Set(["getKeyPair", "encryptedString", "decryptedString", "getKey", "publicKeyFromPem", "privateKeyFromPem", "setRsaPublicKey", "setRsaPrivateKey", "setPublicKey", "setPrivateKey", "importKey", "encrypt", "decrypt", "sign", "verify"]);
    const lastProp = (n) => {
      const c = n.callee;
      if (!c || c.type !== "MemberExpression" && c.type !== "OptionalMemberExpression") return null;
      return !c.computed && c.property.type === "Identifier" ? c.property.name : c.property.type === "StringLiteral" ? c.property.value : null;
    };
    const groups = /* @__PURE__ */ new Map();
    const singles = [];
    const chained = [];
    const RSAJS_FN = /* @__PURE__ */ new Set(["encryptedString", "decryptedString"]);
    const rsaJs = [];
    const bareName = (n) => n.callee?.type === "Identifier" ? n.callee.name : null;
    traverseWhere(ast, (n) => n.type === "CallExpression" && (GROUP.has(lastProp(n) ?? "") || SINGLE.has(lastProp(n) ?? "") || RSAJS_FN.has(bareName(n) ?? "")) || n.type === "NewExpression" && (bareName(n) === "RSAKeyPair" || lastProp(n) === "RSAKeyPair"), {
      NewExpression(q) {
        if (bareName(q.node) === "RSAKeyPair" || lastProp(q.node) === "RSAKeyPair") rsaJs.push({ q, kind: "pair", args: q.get("arguments"), what: "new RSAKeyPair" });
      },
      CallExpression(q) {
        const bare2 = bareName(q.node);
        if (bare2 && RSAJS_FN.has(bare2)) {
          const b = q.scope.getBinding(bare2);
          if (!b || b.scope.path.isProgram() || b.path.isFunctionDeclaration() && b.path.node.params.length === 2) rsaJs.push({ q, kind: bare2, args: q.get("arguments"), what: bare2 });
          return;
        }
        const meth = lastProp(q.node);
        if (!meth) return;
        const args = q.get("arguments");
        if (GROUP.has(meth)) {
          const recv = q.get("callee.object");
          const k = recvKey(recv);
          if (!k && CRYPT_METH.has(meth) && recv.isCallExpression()) chained.push({ recv, u: { q, meth, args } });
          if (k) {
            let g = groups.get(k);
            if (!g) {
              g = { recv, uses: [] };
              groups.set(k, g);
            }
            g.uses.push({ q, meth, args });
          }
        }
        if (SINGLE.has(meth)) {
          const ns = namesOf(q, q.node.callee);
          if (ns && ns.length >= 2) singles.push({ q, meth, args, ns });
        }
      }
    });
    for (const s of singles) {
      const { q, args, ns } = s;
      const is = (...tail) => endsWith(ns, tail);
      const m = s.meth;
      const lib = is("RSAUtils", m) ? "RSAUtils." : "";
      if (m === "getKeyPair" && (lib || args.length >= 3 && libExports.isStringLiteral(args[1].node, { value: "" }))) rsaJs.push({ q, kind: "pair", args, what: lib + m });
      else if (RSAJS_FN.has(m) && (lib || args.length >= 2)) rsaJs.push({ q, kind: m, args, what: lib + m });
      else if (is("crypto", "Cipher", "encrypt") || is("crypto", "Cipher", "decrypt")) {
        const enc = m === "encrypt";
        const w = "KJUR.crypto.Cipher." + m;
        if (args[0]) give(args[0], enc ? "plaintext" : "ciphertext", w + " 的" + (enc ? "明文" : "密文") + "（第 1 个参数）");
        if (args[1]) give(args[1], enc ? "publicKey" : "privateKey", w + " 的" + (enc ? "公钥" : "私钥") + "（第 2 个参数）");
        giveTo(q, enc ? "encrypted" : "decrypted", w + " 的结果");
        const alg = q.node.arguments[2];
        if (!libExports.isStringLiteral(alg) || /^RSA/i.test(alg.value)) nameRsa(q, enc, w);
      } else if (is("pki", "publicKeyFromPem") || is("pki", "privateKeyFromPem")) {
        const role = m === "publicKeyFromPem" ? "publicKey" : "privateKey";
        if (!keyOk(args[0], role)) continue;
        giveTo(q, role, "forge.pki." + m + " 解析出的" + KEY_ZH[role]);
        if (args[0]) give(args[0], role + "Pem", sourceFact("forge.pki." + m, role, "Pem"));
      } else if (is("pki", "setRsaPublicKey") || is("pki", "rsa", "setPublicKey")) {
        giveTo(q, "publicKey", "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join(".") + " 建出的公钥");
        parts(args, 2, "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join("."));
      } else if (is("pki", "setRsaPrivateKey") || is("pki", "rsa", "setPrivateKey")) {
        giveTo(q, "privateKey", "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join(".") + " 建出的私钥");
        parts(args, 8, "forge.pki." + ns.slice(ns.indexOf("pki") + 1).join("."));
      } else if (is("crypto", "subtle", "importKey")) {
        const r = importRole(q);
        if (!r) continue;
        const fmt = q.node.arguments[0].value;
        giveTo(q, r.role, "crypto.subtle.importKey 导入的" + KEY_ZH[r.role] + "（格式 " + fmt + "）");
        if (args[1]) give(args[1], r.role + r.suffix, sourceFact("crypto.subtle.importKey", r.role, r.suffix));
      } else if (is("crypto", "subtle", m)) {
        const alg = algName(q.node.arguments[0]) ?? "";
        const w = "crypto.subtle." + m + "（" + alg + "）";
        if ((m === "encrypt" || m === "decrypt") && /^RSA-OAEP$/i.test(alg)) {
          const enc = m === "encrypt";
          if (args[1]) give(args[1], enc ? "publicKey" : "privateKey", w + " 的" + (enc ? "公钥" : "私钥") + "（第 2 个参数）");
          if (args[2]) give(args[2], enc ? "plaintext" : "ciphertext", w + " 的" + (enc ? "明文" : "密文") + "（第 3 个参数）");
          giveTo(q, enc ? "encrypted" : "decrypted", w + " 的结果");
          nameRsa(q, enc, w);
        } else if ((m === "sign" || m === "verify") && /^(RSASSA-PKCS1-v1_5|RSA-PSS|ECDSA)$/i.test(alg)) {
          if (m === "sign") {
            if (args[1]) give(args[1], "privateKey", w + " 的私钥（第 2 个参数）");
            if (args[2]) give(args[2], "message", w + " 签名的数据（第 3 个参数）");
            giveTo(q, "signature", w + " 的结果（签名）");
          } else {
            if (args[1]) give(args[1], "publicKey", w + " 的公钥（第 2 个参数）");
            if (args[2]) give(args[2], "signature", w + " 的签名（第 3 个参数）");
            if (args[3]) give(args[3], "message", w + " 验签的数据（第 4 个参数）");
          }
        }
      }
    }
    for (const x of rsaJs) {
      const { q, args, what } = x;
      if (x.kind === "pair") {
        const pubOnly = libExports.isStringLiteral(args[1]?.node, { value: "" });
        if (args[0]) give(args[0], "publicExponent", what + " 的第 1 个参数（加密指数 e）");
        if (args[1] && !pubOnly) give(args[1], "privateExponent", what + " 的第 2 个参数（解密指数 d）");
        if (args[2]) give(args[2], "modulus", what + " 的第 3 个参数（模 n）");
        if (pubOnly) giveTo(q, "publicKey", what + " 建出的公钥（解密指数是空的）");
      } else {
        const enc = x.kind === "encryptedString";
        if (args[0]) give(args[0], enc ? "publicKey" : "privateKey", what + " 的第 1 个参数（" + (enc ? "公钥" : "私钥") + "）");
        if (args[1]) give(args[1], enc ? "plaintext" : "ciphertext", what + " 的第 2 个参数（" + (enc ? "明文" : "密文") + "）");
        giveTo(q, enc ? "encrypted" : "decrypted", what + " 的结果");
        nameRsa(q, enc, what);
      }
    }
    for (const { recv, u } of chained) {
      const ks = keySource(recv), role = u.meth.startsWith("encrypt") ? "publicKey" : "privateKey";
      if (!ks || ks.role !== null && ks.role !== role || !keyOk(recv, role, true)) continue;
      give(recv, role, ks.what + " 解析出的" + KEY_ZH[role]);
      crypt(u, KEY_ZH[role] + "对象", true);
    }
    for (const { recv, uses } of groups.values()) {
      const ms = new Set(uses.map((u) => u.meth));
      const rb = recv.isIdentifier() ? recv.scope.getBinding(recv.node.name) : void 0;
      let def = rb ? definition(rb) : null;
      if (def?.isAwaitExpression()) def = def.get("argument");
      const made = def?.isNewExpression() ? namesOf(def, def.node.callee) ?? [] : null;
      if (made && made.length === 1 && made[0] === "JSEncrypt" && globalRoot(def, "JSEncrypt")) continue;
      if ((ms.has("setPublicKey") || ms.has("setPrivateKey")) && [...CRYPT_METH].some((x) => ms.has(x))) {
        const why = "（同一个实例上设了密钥又加解密，JSEncrypt 的用法）";
        for (const u of uses) {
          if ((u.meth === "setPublicKey" || u.meth === "setPrivateKey") && u.args[0]) give(u.args[0], u.meth === "setPublicKey" ? "publicKey" : "privateKey", u.meth + " 的" + (u.meth === "setPublicKey" ? "公钥" : "私钥") + why);
          if (CRYPT_METH.has(u.meth)) crypt(u, "JSEncrypt", !!made && !otherAlgo(made));
        }
        if (rb && made && !otherAlgo(made)) record2(rb, "rsa", "new 出来的实例" + why);
        continue;
      }
      if (made && made[made.length - 1] === "RSAKey" || made && !otherAlgo(made) && uses.some((u) => u.meth === "setPublic" && u.args.length === 2) && ms.has("encrypt")) {
        for (const u of uses) {
          if (u.meth === "setPublic") parts(u.args, 2, "RSAKey.setPublic");
          if (u.meth === "setPrivate") parts(u.args, 3, "RSAKey.setPrivate");
          if (u.meth === "setPrivateEx") parts(u.args, 8, "RSAKey.setPrivateEx");
          if (u.meth === "encrypt" || u.meth === "decrypt") crypt(u, "RSAKey", true);
        }
        if (rb && made) record2(rb, "rsa", made[made.length - 1] === "RSAKey" ? "new RSAKey() 的实例" : "new 出来的实例（同一个实例上 setPublic(n, e) 又 encrypt，RSAKey 的用法）");
        continue;
      }
      const ks = def ? keySource(def) : null;
      if (ks) {
        const pub = uses.some((u) => ["encrypt", "verify", "verifyString"].includes(u.meth));
        const pri = uses.some((u) => ["decrypt", "sign", "signString"].includes(u.meth));
        if (pub === pri) continue;
        const role = pub ? "publicKey" : "privateKey";
        if (ks.role !== null && ks.role !== role || !keyOk(recv, role, true)) continue;
        if (ks.role === null) give(recv, role, ks.what + " 解析出的" + KEY_ZH[role] + "（之后用它" + (pub ? "加密或验签" : "解密或签名") + "）");
        else if (ks.suffix === "Hex") give(recv, role, ks.what + " 解析出的" + KEY_ZH[role] + "（第 3 个参数写明了）");
        for (const u of uses) if (u.meth === "encrypt" || u.meth === "decrypt") crypt(u, KEY_ZH[role] + "对象", true);
        continue;
      }
      if (made && endsWith(made, ["crypto", "Signature"]) && ms.has("init") && ms.has("sign") !== ms.has("verify")) {
        const role = ms.has("sign") ? "privateKey" : "publicKey";
        for (const u of uses) if (u.meth === "init" && u.args[0]) give(u.args[0], role, "KJUR.crypto.Signature 的 init 传入的" + KEY_ZH[role] + "（之后" + (role === "privateKey" ? "签名" : "验签") + "）");
      }
    }
  }
  const ciphers = new Set(got.keys()), digests = /* @__PURE__ */ new Set();
  nameDigestFunctions(ast, constants, { bindingOf, returning, lastName: lastName2, converts: (n) => CONVERT.test(n), record: (b, name, fact) => {
    if (!ciphers.has(b)) {
      record2(b, name, fact);
      digests.add(b);
    }
  } });
  const isFn2 = (b) => b.path.isFunctionDeclaration() && b.constantViolations.length === 0 || !!definition(b)?.isFunction();
  const out = [];
  for (const [b, e] of got) {
    if (e.names.size !== 1 || typeof b.identifier.start !== "number") continue;
    const o = toOriginal(b.identifier.start);
    if (!o.exact) continue;
    out.push({ declStart: o.offset, original: b.identifier.name, name: [...e.names][0], facts: e.facts.slice(0, 3), constant: isFixedBinding(b), ...isFn2(b) ? { fn: true } : {}, ...digests.has(b) ? { digest: true } : {} });
  }
  return out.sort((a, b) => a.declStart - b.declStart);
}
const sub = (p, k) => p.get(k);
const subs = (p, k) => p.get(k);
const strip = (p) => {
  let x = p;
  while (libExports.isParenthesizedExpression(x.node)) x = sub(x, "expression");
  return x;
};
const ancestors = (p) => {
  const out = [];
  for (let x = p; x; x = x.parentPath) out.push(x);
  return out.reverse();
};
function treeOrder(a, b) {
  const x = ancestors(a), y = ancestors(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i].node === y[i].node) i++;
  if (i === x.length || i === y.length || i === 0) return 0;
  const p = x[i], q = y[i], keys = libExports.VISITOR_KEYS[x[i - 1].node.type] ?? [];
  const slot = (z) => keys.indexOf(z.listKey ?? z.key);
  const d = slot(p) - slot(q) || Number(p.key) - Number(q.key);
  return d < 0 ? -1 : d > 0 ? 1 : 0;
}
function alwaysRuns(p, fn) {
  const body = fn.node.body;
  if (!libExports.isBlockStatement(body)) return false;
  for (let q = p; q?.parentPath; q = q.parentPath) {
    const parent = q.parent, key = q.listKey ?? q.key;
    if (parent === body) return true;
    const ok = libExports.isSequenceExpression(parent) || libExports.isExpressionStatement(parent) || libExports.isVariableDeclaration(parent) || libExports.isParenthesizedExpression(parent) || libExports.isUnaryExpression(parent) || libExports.isBinaryExpression(parent) || libExports.isArrayExpression(parent) || libExports.isObjectExpression(parent) || libExports.isObjectProperty(parent) || libExports.isCallExpression(parent) || libExports.isNewExpression(parent) || libExports.isMemberExpression(parent) || libExports.isTemplateLiteral(parent) || libExports.isReturnStatement(parent) || libExports.isThrowStatement(parent) || libExports.isVariableDeclarator(parent) && key === "init" || libExports.isAssignmentExpression(parent) && !/^(?:&&|\|\||\?\?)=$/.test(parent.operator) || (libExports.isIfStatement(parent) || libExports.isConditionalExpression(parent)) && key === "test" || libExports.isLogicalExpression(parent) && key === "left" || libExports.isForStatement(parent) && key === "init";
    if (!ok) return false;
  }
  return false;
}
function singleWrite(b) {
  const d = b?.path.node;
  if (!b || !["var", "let", "const"].includes(b.kind) || libExports.isProgram(b.scope.block) || !libExports.isVariableDeclarator(d) || !libExports.isIdentifier(d.id)) return null;
  const decl = b.path.parentPath;
  if (!decl || !libExports.isVariableDeclaration(decl.node) || libExports.isForXStatement(decl.parent) && decl.key === "left") return null;
  let at2, value;
  if (d.init) {
    if (b.constantViolations.length) return null;
    at2 = b.path;
    value = sub(b.path, "init");
  } else {
    const w = b.constantViolations[0];
    if (b.constantViolations.length !== 1 || !libExports.isAssignmentExpression(w.node, { operator: "=" }) || !libExports.isIdentifier(w.node.left, { name: b.identifier.name })) return null;
    at2 = w;
    value = sub(w, "right");
  }
  const fn = at2.getFunctionParent();
  if (!fn || fn.node !== b.scope.getFunctionParent()?.path.node || !alwaysRuns(at2, fn) || evalMayWrite(b.scope.block, b.identifier.name)) return null;
  return { at: at2, value, fn };
}
class RunOrder {
  /** 函数 → 直接写在它里面的函数声明 → 提到这个声明的地方 */
  hoisted = /* @__PURE__ */ new Map();
  early = /* @__PURE__ */ new Map();
  hoistedOf(fn) {
    const had = this.hoisted.get(fn.node);
    if (had) return had;
    const found = /* @__PURE__ */ new Map();
    fn.traverse({
      Function(p) {
        if (libExports.isFunctionDeclaration(p.node)) {
          const name = p.node.id?.name, b = name ? p.parentPath.scope.getBinding(name) : void 0;
          found.set(p.node, b ? b.referencePaths : []);
        }
        p.skip();
      }
    });
    this.hoisted.set(fn.node, found);
    return found;
  }
  /** 在 w 这次赋值完成之前就可能被调用的函数声明 */
  earlyOf(w) {
    const had = this.early.get(w.at.node);
    if (had) return had;
    const out = /* @__PURE__ */ new Set(), all = this.hoistedOf(w.fn);
    let grown = true;
    while (grown) {
      grown = false;
      for (const [node, refs] of all) {
        if (out.has(node)) continue;
        const reachable = refs.some((r) => {
          const top = topFunction(r, w.fn);
          if (top && all.has(top.node)) return top.node !== node && out.has(top.node);
          return treeOrder(w.at, r) !== -1;
        });
        if (reachable) {
          out.add(node);
          grown = true;
        }
      }
    }
    this.early.set(w.at.node, out);
    return out;
  }
  /** read 一定在 w 这次赋值之后执行 */
  after(w, read) {
    const top = topFunction(read, w.fn);
    if (top === void 0) return false;
    if (!top) return treeOrder(w.at, read) === -1;
    return libExports.isFunctionDeclaration(top.node) ? !this.earlyOf(w).has(top.node) : treeOrder(w.at, top) === -1;
  }
}
function topFunction(p, fn) {
  let top = null;
  for (let x = p; x; x = x.parentPath) {
    if (x.node === fn.node) return top;
    if (libExports.isFunction(x.node)) top = x;
  }
  return void 0;
}
function iifeArgument(b) {
  if (!b || b.kind !== "param" || b.constantViolations.length) return null;
  const fn = b.scope.path, n = fn.node, name = b.identifier.name;
  if (!(libExports.isFunctionExpression(n) || libExports.isArrowFunctionExpression(n)) || n.generator || n.async || n.params.some((p) => !libExports.isIdentifier(p))) return null;
  const index = n.params.findIndex((p) => libExports.isIdentifier(p, { name }));
  if (index < 0 || n.params.filter((p) => libExports.isIdentifier(p, { name })).length !== 1 || calledByName(fn)) return null;
  let callee = fn, shift = 0;
  while (callee.parentPath && libExports.isParenthesizedExpression(callee.parent)) callee = callee.parentPath;
  const m = callee.parent;
  if (libExports.isMemberExpression(m) && m.object === callee.node && !m.computed && libExports.isIdentifier(m.property, { name: "call" })) {
    callee = callee.parentPath;
    shift = 1;
  }
  if (!callee.parentPath || !libExports.isCallExpression(callee.parent) || callee.parent.callee !== callee.node) return null;
  const args = subs(callee.parentPath, "arguments"), at2 = index + shift;
  if (!args[at2] || args.slice(0, at2 + 1).some((x) => !libExports.isExpression(x.node)) || evalMayWrite(n, name) || usesArguments(fn)) return null;
  return args[at2];
}
function calledByName(fn) {
  const id2 = libExports.isFunctionExpression(fn.node) ? fn.node.id : null;
  return !!id2 && !!fn.scope.getBinding(id2.name)?.referenced;
}
function usesArguments(fn) {
  let found = false;
  fn.traverse({
    Function(p) {
      if (!libExports.isArrowFunctionExpression(p.node)) p.skip();
    },
    Identifier(p) {
      if (p.node.name === "arguments" && p.isReferencedIdentifier()) {
        found = true;
        p.stop();
      }
    }
  });
  return found;
}
let Reject$1 = class Reject extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
const range$1 = (n) => ({
  start: n && typeof n.start === "number" ? n.start : null,
  end: n && typeof n.end === "number" ? n.end : null
});
const compact$2 = (n) => generate(n, { compact: true }).code.slice(0, 200);
function stripLoc(n) {
  libExports.traverseFast(n, (x) => {
    x.start = void 0;
    x.end = void 0;
    x.loc = null;
    delete x.extra?.parenthesized;
  });
  return n;
}
const isLiteralValue = (v) => libExports.isStringLiteral(v) || libExports.isNumericLiteral(v) || libExports.isBooleanLiteral(v) || libExports.isNullLiteral(v) || libExports.isUnaryExpression(v, { operator: "-" }) && libExports.isNumericLiteral(v.argument);
const evalCache$1 = /* @__PURE__ */ new WeakMap();
function evalBlocksProof(block, name, ownKeys) {
  let byName2 = evalCache$1.get(block);
  if (!byName2) {
    byName2 = /* @__PURE__ */ new Map();
    evalCache$1.set(block, byName2);
  }
  const ck = name + "|" + [...ownKeys].join(",");
  if (byName2.has(ck)) return byName2.get(ck);
  let reason = null;
  libExports.traverseFast(block, (n) => {
    if (reason) return;
    if (libExports.isWithStatement(n)) {
      reason = "所在函数里有 with 语句";
      return;
    }
    if (!libExports.isCallExpression(n) || !libExports.isIdentifier(n.callee, { name: "eval" })) return;
    const arg = n.arguments[0];
    if (n.arguments.length !== 1 || !libExports.isStringLiteral(arg)) {
      reason = "所在函数里有参数不是字符串字面量的直接 eval，执行的代码未知";
      return;
    }
    reason = evalCodeProblem(arg.value, name, ownKeys);
  });
  byName2.set(ck, reason);
  return reason;
}
function evalCodeProblem(code, name, ownKeys) {
  let ast;
  try {
    ast = parseCode(code);
  } catch {
    return "直接 eval 的字符串无法解析";
  }
  let problem = null;
  traverse$3(ast, {
    Program(p) {
      for (const [bn, b] of Object.entries(p.scope.bindings)) {
        if (bn === name && (b.kind === "var" || b.kind === "hoisted")) problem = "直接 eval 的代码声明了 " + name + "，会改写原绑定";
      }
    },
    WithStatement() {
      problem = problem ?? "直接 eval 的代码里有 with";
    },
    FunctionDeclaration(p) {
      if (p.node.id && p.node.id.name === name && !p.getFunctionParent()) problem = problem ?? "直接 eval 的代码里（块中）声明了函数 " + name + "，会改写原绑定";
    },
    CallExpression(p) {
      if (libExports.isIdentifier(p.node.callee, { name: "eval" })) problem = problem ?? "直接 eval 的代码里还有直接 eval";
    },
    Identifier(p) {
      if (problem || p.node.name !== name || !p.isReferencedIdentifier()) return;
      if (p.scope.getBinding(name)) return;
      const m = p.parentPath;
      if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== p.node || isWriteContext(m)) {
        problem = "直接 eval 的代码里 " + name + " 被写入或传出";
        return;
      }
      const k = constKeyOf(m);
      if (k !== null && MUTATOR_KEYS.has(k)) problem = "直接 eval 的代码里调用了会改写对象的内置方法 " + k;
      else if (k !== null && !ownKeys.has(k) && isCalleeSlot(m)) problem = "直接 eval 的代码里以 " + name + " 为 this 调用继承的方法 " + k;
    }
  });
  return problem;
}
function usesThis(fn) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (libExports.isThisExpression(n)) {
      found = true;
      return;
    }
    if (libExports.isCallExpression(n) && libExports.isIdentifier(n.callee, { name: "eval" })) {
      found = true;
      return;
    }
    for (const k of libExports.VISITOR_KEYS[n.type] || []) {
      const v = n[k];
      for (const c of Array.isArray(v) ? v : v ? [v] : []) {
        if (!c || typeof c.type !== "string") continue;
        if (libExports.isFunction(c) && !libExports.isArrowFunctionExpression(c)) continue;
        visit(c);
      }
    }
  };
  for (const p of fn.params) visit(p);
  visit(fn.body);
  return found;
}
const proxyCache = /* @__PURE__ */ new WeakMap();
function proxySpecOf(fn, table) {
  if (!proxyCache.has(fn)) proxyCache.set(fn, computeProxySpec(fn));
  const spec = proxyCache.get(fn);
  return spec && aliasReadsSafe(spec, table) ? spec : null;
}
function aliasReadsSafe(spec, table) {
  const list = table.parentPath?.container;
  const before = (d) => {
    const st = d.parentPath, own = table.parentPath;
    if (!d.isVariableDeclarator() || !st || !own || !Array.isArray(list) || st.container !== list) return false;
    return st.node === own.node ? d.key < table.key : st.key < own.key;
  };
  return spec.aliasReads.every((name) => {
    if (spec.params.includes(name)) return true;
    const b = table.scope.getBinding(name);
    return !!b && (b.kind === "var" || b.kind === "hoisted" || b.kind === "param" || (b.kind === "const" || b.kind === "let") && before(b.path));
  });
}
function computeProxySpec(fn) {
  if (!libExports.isFunctionExpression(fn) || fn.async || fn.generator) return null;
  const params = [];
  for (const p of fn.params) {
    if (!libExports.isIdentifier(p) || params.includes(p.name) || p.name === "arguments") return null;
    params.push(p.name);
  }
  if (fn.body.body.length === 0 || fn.body.directives && fn.body.directives.length > 0) return null;
  const aliasReads = [];
  for (const st of fn.body.body.slice(0, -1)) {
    if (!libExports.isVariableDeclaration(st) || !/^(?:var|let|const)$/.test(st.kind)) return null;
    for (const d of st.declarations) {
      if (!libExports.isIdentifier(d.id) || params.includes(d.id.name) || d.id.name === "arguments") return null;
      if (d.init == null) continue;
      if (!libExports.isIdentifier(d.init)) return null;
      const from = d.init.name, local = fn.body.body.flatMap((x) => libExports.isVariableDeclaration(x) ? x.declarations.map((y) => ({ kind: x.kind, y })) : []).find((x) => libExports.isIdentifier(x.y.id) && x.y.id.name === from);
      if (local && local.kind !== "var") return null;
      if (!local) aliasReads.push(from);
    }
  }
  const ret = fn.body.body[fn.body.body.length - 1];
  if (!libExports.isReturnStatement(ret) || !ret.argument) return null;
  const expr = ret.argument;
  const order = [];
  const conditional = /* @__PURE__ */ new Set();
  const typeofParams = /* @__PURE__ */ new Set();
  let ok = true;
  const effect = () => {
    if (order.length < params.length) ok = false;
  };
  const visit = (n, cond) => {
    if (!ok) return;
    if (libExports.isIdentifier(n)) {
      if (!params.includes(n.name)) {
        ok = false;
        return;
      }
      order.push(n.name);
      if (cond) conditional.add(n.name);
      return;
    }
    if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) || libExports.isNullLiteral(n)) return;
    if (libExports.isUnaryExpression(n) && n.operator !== "delete") {
      if (n.operator === "typeof" && libExports.isIdentifier(n.argument)) typeofParams.add(n.argument.name);
      visit(n.argument, cond);
      if (n.operator === "+" || n.operator === "-" || n.operator === "~") effect();
      return;
    }
    if (libExports.isBinaryExpression(n)) {
      if (libExports.isPrivateName(n.left)) {
        ok = false;
        return;
      }
      visit(n.left, cond);
      visit(n.right, cond);
      if (n.operator !== "===" && n.operator !== "!==") effect();
      return;
    }
    if (libExports.isLogicalExpression(n)) {
      visit(n.left, cond);
      visit(n.right, true);
      return;
    }
    if (libExports.isConditionalExpression(n)) {
      visit(n.test, cond);
      visit(n.consequent, true);
      visit(n.alternate, true);
      return;
    }
    if (libExports.isCallExpression(n) || libExports.isNewExpression(n)) {
      if (libExports.isV8IntrinsicIdentifier(n.callee) || libExports.isSuper(n.callee)) {
        ok = false;
        return;
      }
      visit(n.callee, cond);
      for (const a of n.arguments) {
        if (!libExports.isExpression(a)) {
          ok = false;
          return;
        }
        visit(a, cond);
      }
      effect();
      return;
    }
    if (libExports.isMemberExpression(n)) {
      visit(n.object, cond);
      if (n.computed) visit(n.property, cond);
      else if (!libExports.isIdentifier(n.property)) ok = false;
      effect();
      return;
    }
    ok = false;
  };
  visit(expr, false);
  if (!ok) return null;
  if (order.length !== params.length || order.some((name, i) => name !== params[i])) return null;
  return { params, expr, conditional, typeofParams, aliasReads };
}
function isSafeArg(arg) {
  const n = arg.node;
  if (libExports.isUnaryExpression(n) && (n.operator === "!" || n.operator === "typeof" || n.operator === "void")) return isSafeArg(arg.get("argument"));
  if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) || libExports.isNullLiteral(n)) return true;
  if (libExports.isIdentifier(n)) {
    const b = arg.scope.getBinding(n.name);
    return !!b && (b.kind === "var" || b.kind === "param" || b.kind === "hoisted");
  }
  return false;
}
function instantiate(spec, args) {
  const byName2 = new Map(spec.params.map((p, i) => [p, args[i]]));
  const build = (n, parent, key) => {
    if (libExports.isIdentifier(n) && !(parent && libExports.isMemberExpression(parent) && key === "property" && !parent.computed)) {
      const arg = byName2.get(n.name);
      const inCalleeSlot = !!parent && ((libExports.isCallExpression(parent) || libExports.isNewExpression(parent)) && key === "callee");
      if (inCalleeSlot && (libExports.isMemberExpression(arg) || libExports.isOptionalMemberExpression(arg) || libExports.isIdentifier(arg, { name: "eval" }))) {
        return libExports.sequenceExpression([libExports.numericLiteral(0), arg]);
      }
      return arg;
    }
    const copy = { ...n };
    for (const k of libExports.VISITOR_KEYS[n.type] || []) {
      const v = n[k];
      if (Array.isArray(v)) copy[k] = v.map((c) => c && typeof c.type === "string" ? build(c, n, k) : c);
      else if (v && typeof v.type === "string") copy[k] = build(v, n, k);
    }
    copy.start = void 0;
    copy.end = void 0;
    copy.loc = null;
    copy.leadingComments = null;
    copy.trailingComments = null;
    copy.innerComments = null;
    if (copy.extra) copy.extra = { ...copy.extra, parenthesized: false };
    return copy;
  };
  return build(spec.expr, null, null);
}
function staticKey(m) {
  if (!m.computed && libExports.isIdentifier(m.property)) return m.property.name;
  if (m.computed && libExports.isStringLiteral(m.property)) return m.property.value;
  return null;
}
const MUTATOR_KEYS = /* @__PURE__ */ new Set(["__defineGetter__", "__defineSetter__", "__proto__"]);
const OBJECT_ASSUMPTIONS = [
  "动态键（例如没有运行时证据的解码调用算出的键）在运行时只落在对象自己的属性上，或落在不改写对象的内置方法上",
  "页面没有在 Object.prototype 上添加会改写 this 的方法或访问器"
];
function constKeyOf(m) {
  const node = m.node;
  if (!node.computed) return libExports.isIdentifier(node.property) ? node.property.name : null;
  if (libExports.isStringLiteral(node.property)) return node.property.value;
  if (libExports.isNumericLiteral(node.property)) return String(node.property.value);
  try {
    const r = m.get("property").evaluate();
    if (r.confident && (typeof r.value === "string" || typeof r.value === "number")) return String(r.value);
  } catch {
  }
  return null;
}
function isCalleeSlot(m) {
  const p = m.parentPath;
  if (!p) return false;
  if ((p.isCallExpression() || p.isOptionalCallExpression() || p.isNewExpression()) && p.node.callee === m.node) return true;
  if (p.isTaggedTemplateExpression() && p.node.tag === m.node) return true;
  return false;
}
function isWriteContext(m) {
  const p = m.parentPath;
  if (!p) return false;
  if (p.isAssignmentExpression() && p.node.left === m.node) return true;
  if (p.isUpdateExpression()) return true;
  if (p.isUnaryExpression({ operator: "delete" })) return true;
  if ((p.isForInStatement() || p.isForOfStatement()) && p.node.left === m.node) return true;
  if (p.isArrayPattern() || p.isRestElement() || p.isAssignmentPattern() && p.node.left === m.node) return true;
  if (p.isObjectProperty() && p.parentPath?.isObjectPattern() && p.node.value === m.node) return true;
  return false;
}
function checkInert(stmt, fnScope, tableOf, upTo) {
  const roots = upTo !== void 0 && stmt.isVariableDeclaration() ? stmt.get("declarations").slice(0, upTo + 1) : [stmt];
  for (const root of roots) root.traverse({
    Function(p) {
      let q = p;
      while (q && q.parentPath && (q.parentPath.isObjectProperty() || q.parentPath.isObjectExpression() || q.parentPath.isArrayExpression())) q = q.parentPath;
      if (!q || !q.parentPath || !q.parentPath.isVariableDeclarator() || q.key !== "init") {
        throw new Reject$1("init-runs-local-code", "声明里的函数表达式不是直接存进变量（可能在对象建好之前被外部代码调用）");
      }
      p.skip();
    },
    Class(p) {
      throw new Reject$1("init-runs-local-code", "声明里有类定义（静态字段 / 静态块会在声明时执行）");
    },
    CallExpression(p) {
      if (libExports.isFunction(p.node.callee)) throw new Reject$1("init-runs-local-code", "声明里立即调用了本函数里的函数");
      if (libExports.isIdentifier(p.node.callee, { name: "eval" })) throw new Reject$1("init-runs-local-code", "对象建好之前，声明里有直接 eval，它的代码能调用本函数里的函数");
    },
    NewExpression(p) {
      if (libExports.isFunction(p.node.callee) || libExports.isClass(p.node.callee)) throw new Reject$1("init-runs-local-code", "声明里立即构造了本函数里的函数");
    },
    TaggedTemplateExpression(p) {
      if (libExports.isFunction(p.node.tag)) throw new Reject$1("init-runs-local-code", "声明里立即调用了本函数里的函数");
    },
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const b = p.scope.getBinding(p.node.name);
      if (!b || b.scope !== fnScope) return;
      if (b.kind === "param") return;
      const parent = p.parentPath;
      if (parent?.isMemberExpression() && parent.node.object === p.node && staticKey(parent.node) !== null && !isWriteContext(parent) && !isCalleeSlot(parent) && tableOf(b)) return;
      const isCallee2 = !!parent && (parent.isCallExpression() || parent.isNewExpression()) && parent.node.callee === p.node;
      if (isCallee2 && b.path.isVariableDeclarator()) {
        const init = b.path.node.init;
        if (libExports.isIdentifier(init)) {
          const ob = b.path.scope.getBinding(init.name);
          if (!ob || ob.scope !== fnScope) return;
        }
      }
      throw new Reject$1("init-runs-local-code", "对象建好之前，声明里读取或调用了本函数里的 " + p.node.name);
    }
  });
}
class Unwritten {
  /** 正在证明的（先假设没被改过）和这一次里已经证明的 */
  state = /* @__PURE__ */ new Map();
  constructor(first) {
    this.state.set(first.binding, first);
  }
  /** 绑定是没被改过的对象表：返回它的属性 */
  table(b) {
    const known = this.state.get(b);
    if (known !== void 0) return known;
    const declPath = b.path;
    if (!declPath.isVariableDeclarator() || !objectInit(declPath.node)) {
      this.state.set(b, null);
      return null;
    }
    const info = { name: b.identifier.name, declPath, binding: b, props: /* @__PURE__ */ new Map() };
    this.state.set(b, info);
    try {
      prove(info, this);
    } catch (e) {
      if (!(e instanceof Reject$1)) throw e;
      let later = false;
      for (const [k, v] of [...this.state]) {
        if (later && v) this.state.delete(k);
        if (k === b) later = true;
      }
      this.state.set(b, null);
      return null;
    }
    return info;
  }
  /** 表没被改过时表达式的值；只算字面量、表里的字面量、比较和包装函数，算不出的 undefined */
  value(n, scope, args, depth) {
    if (!n || depth > 12) return void 0;
    if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n)) return n.value;
    if (libExports.isIdentifier(n)) return args.get(n.name);
    if (libExports.isUnaryExpression(n, { operator: "!" })) {
      const v = this.value(n.argument, scope, args, depth + 1);
      return v === void 0 ? void 0 : !v;
    }
    if (libExports.isBinaryExpression(n) && /^[!=]==?$/.test(n.operator)) {
      const a = this.value(n.left, scope, args, depth + 1), b2 = a === void 0 ? void 0 : this.value(n.right, scope, args, depth + 1);
      return a === void 0 || b2 === void 0 || typeof a !== typeof b2 ? void 0 : a === b2 === (n.operator[0] === "=");
    }
    const call = libExports.isCallExpression(n), m = call ? n.callee : n;
    if (!libExports.isMemberExpression(m) || !libExports.isIdentifier(m.object) || args.has(m.object.name)) return void 0;
    const key = staticKey(m), b = scope.getBinding(m.object.name), info = key !== null && b ? this.table(b) : null, got = info?.props.get(key)?.value;
    if (!info || !got) return void 0;
    const home = info.declPath.scope;
    if (!call) return this.value(got, home, /* @__PURE__ */ new Map(), depth + 1);
    if (!libExports.isFunctionExpression(got) || got.async || got.generator || !got.params.every((p) => libExports.isIdentifier(p))) return void 0;
    const body = got.body.body, ret = body[body.length - 1], names = new Set(got.params.map((p) => p.name));
    if (!libExports.isReturnStatement(ret) || !body.slice(0, -1).every((st) => libExports.isVariableDeclaration(st) && st.declarations.every((d) => {
      if (!libExports.isIdentifier(d.id) || !(d.init == null || libExports.isIdentifier(d.init)) || names.has(d.id.name)) return false;
      names.add(d.id.name);
      return true;
    }))) return void 0;
    const inner = /* @__PURE__ */ new Map();
    for (let i = 0; i < got.params.length; i++) {
      const v = this.value(n.arguments[i], scope, args, depth + 1);
      if (v === void 0) return void 0;
      inner.set(got.params[i].name, v);
    }
    let hidden = false;
    libExports.traverseFast(ret, (x) => {
      if (libExports.isMemberExpression(x) && libExports.isIdentifier(x.object) && names.has(x.object.name)) hidden = true;
    });
    return hidden ? void 0 : this.value(ret.argument, home, inner, depth + 1);
  }
  /** 这个位置永远执行不到 */
  unreachable(at2) {
    for (let p = at2; p?.parentPath; p = p.parentPath) {
      const up = p.parentPath.node;
      if ((libExports.isIfStatement(up) || libExports.isConditionalExpression(up)) && p.key !== "test") {
        const v = this.value(up.test, p.parentPath.scope, /* @__PURE__ */ new Map(), 0);
        if (v !== void 0 && !!v === (p.key === "alternate")) return true;
      } else if (libExports.isLogicalExpression(up) && p.key === "right" && up.operator !== "??") {
        const v = this.value(up.left, p.parentPath.scope, /* @__PURE__ */ new Map(), 0);
        if (v !== void 0 && !!v === (up.operator === "||")) return true;
      }
    }
    return false;
  }
}
function prove(info, unwritten = new Unwritten(info)) {
  const { binding, declPath, name } = info;
  if (libExports.isProgram(binding.scope.block)) throw new Reject$1("global-binding", name + " 声明在脚本顶层，是全局变量，别的脚本可能改写");
  if (binding.path.node !== declPath.node || !["var", "let", "const"].includes(binding.kind)) throw new Reject$1("reassigned", name + " 不是这条声明定义的变量");
  const stmt = declPath.parentPath;
  const body = stmt.parentPath;
  const fn = body?.parentPath;
  if (!stmt.isVariableDeclaration() || !body?.isBlockStatement() || !fn?.isFunction() || stmt.listKey !== "body" || typeof stmt.key !== "number") {
    throw new Reject$1("not-function-top", name + " 的声明不在函数体的语句列表里");
  }
  const ownKeys = /* @__PURE__ */ new Set();
  for (const p of declPath.node.init.properties) {
    if (libExports.isObjectProperty(p) && !p.computed) {
      if (libExports.isIdentifier(p.key)) ownKeys.add(p.key.name);
      else if (libExports.isStringLiteral(p.key)) ownKeys.add(p.key.value);
    }
  }
  const evalProblem = evalBlocksProof(fn.node, name, ownKeys);
  if (evalProblem) throw new Reject$1("eval-or-with", evalProblem + "，绑定分析不可信");
  if (!fn.node.params.every((p) => libExports.isIdentifier(p))) throw new Reject$1("non-simple-params", "函数参数有默认值、解构或剩余参数");
  const tableOf = (b) => unwritten.table(b);
  const siblings = body.get("body");
  for (let i = 0; i < stmt.key; i++) {
    const s = siblings[i];
    if (s.isFunctionDeclaration()) continue;
    if (s.isVariableDeclaration()) {
      checkInert(s, fn.scope, tableOf);
      continue;
    }
    try {
      checkInert(s, fn.scope, tableOf);
    } catch (e) {
      if (e instanceof Reject$1) throw new Reject$1("not-function-top", name + " 的声明之前有会执行的语句（第 " + (i + 1) + " 条），它能碰到本函数里的东西：" + e.message.replace(/^对象建好之前，声明里/, ""));
      throw e;
    }
  }
  checkInert(stmt, fn.scope, tableOf, stmt.node.declarations.indexOf(declPath.node));
  const obj = declPath.node.init;
  for (const p of obj.properties) {
    if (!libExports.isObjectProperty(p) || p.computed) throw new Reject$1("non-plain-literal", "对象字面量里有计算键、方法、getter/setter 或展开");
    const key = libExports.isIdentifier(p.key) ? p.key.name : libExports.isStringLiteral(p.key) ? p.key.value : null;
    if (key === null) throw new Reject$1("non-plain-literal", "对象字面量里有数字等非字符串键");
    if (key === "__proto__") throw new Reject$1("non-plain-literal", "对象字面量设置了 __proto__");
    if (info.props.has(key)) throw new Reject$1("duplicate-key", "属性 " + key + " 出现了两次");
    if (!libExports.isExpression(p.value)) throw new Reject$1("non-plain-literal", "属性 " + key + " 的值不是表达式");
    if (libExports.isFunction(p.value) && !libExports.isArrowFunctionExpression(p.value) && usesThis(p.value)) {
      throw new Reject$1("function-uses-this", "属性 " + key + " 的函数用到了 this（或有直接 eval，字符串里可能用 this），调用时可能改写对象");
    }
    info.props.set(key, { prop: p, value: p.value });
  }
  for (const v of binding.constantViolations) if (!unwritten.unreachable(v)) throw new Reject$1("reassigned", name + " 在别处被重新赋值或重复声明");
  for (const r of binding.referencePaths) {
    const problem = useProblem(info, r);
    if (problem && !unwritten.unreachable(r)) throw problem;
  }
}
function useProblem(info, r) {
  const { name } = info;
  const m = r.parentPath;
  if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== r.node) {
    return new Reject$1("escapes", name + " 本身被传出、赋值或参与运算（第 " + (r.node.loc?.start.line ?? "?") + " 行），可能在别处被改写");
  }
  if (isWriteContext(m)) return new Reject$1("written", name + " 的属性被写入、自增或删除（第 " + (r.node.loc?.start.line ?? "?") + " 行）");
  const k = constKeyOf(m);
  if (k !== null && MUTATOR_KEYS.has(k) && !info.props.has(k)) {
    return new Reject$1("written", name + "." + k + " 是会改写对象的内置方法（第 " + (r.node.loc?.start.line ?? "?") + " 行）");
  }
  if (k !== null && !info.props.has(k) && isCalleeSlot(m)) {
    return new Reject$1("escapes", "以 " + name + " 为 this 调用继承的方法 " + k + "（例如 valueOf 会返回对象本身，第 " + (r.node.loc?.start.line ?? "?") + " 行），对象可能被泄漏后改写");
  }
  return null;
}
function readOnlyProperties(binding) {
  const declPath = binding.path;
  if (!declPath.isVariableDeclarator() || !objectInit(declPath.node)) return null;
  const info = { name: binding.identifier.name, declPath, binding, props: /* @__PURE__ */ new Map() };
  try {
    prove(info);
  } catch (e) {
    if (e instanceof Reject$1) return null;
    throw e;
  }
  return info.props;
}
const RESERVED_KEY_WORDS = /* @__PURE__ */ new Set(["__proto__", "constructor"]);
function inertValue(n) {
  if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) || libExports.isNullLiteral(n) || libExports.isBigIntLiteral(n)) return true;
  if (libExports.isTemplateLiteral(n)) return n.expressions.length === 0;
  if (libExports.isFunctionExpression(n) || libExports.isArrowFunctionExpression(n)) return true;
  if (libExports.isUnaryExpression(n)) return n.operator !== "delete" && n.operator !== "typeof" && inertValue(n.argument);
  if (libExports.isBinaryExpression(n)) return !libExports.isPrivateName(n.left) && n.operator !== "in" && n.operator !== "instanceof" && inertValue(n.left) && inertValue(n.right);
  if (libExports.isLogicalExpression(n)) return inertValue(n.left) && inertValue(n.right);
  return false;
}
function readsTable(n, own, scope) {
  if (!libExports.isMemberExpression(n) || !libExports.isIdentifier(n.object) || n.object.name === own) return false;
  const key = staticKey(n), d = scope.getBinding(n.object.name)?.path.node;
  return key !== null && !!d && objectInit(d) && d.init.properties.every((p) => libExports.isObjectProperty(p) && !p.computed);
}
const objectInit = (n) => n.type === "VariableDeclarator" && libExports.isIdentifier(n.id) && libExports.isObjectExpression(n.init);
function assemblyKey(a, name) {
  if (!libExports.isAssignmentExpression(a, { operator: "=" }) || !libExports.isMemberExpression(a.left) || !libExports.isIdentifier(a.left.object, { name })) return null;
  const m = a.left;
  const k = m.computed ? libExports.isStringLiteral(m.property) ? m.property.value : null : libExports.isIdentifier(m.property) ? m.property.name : null;
  return k === null || k === "__proto__" ? null : k;
}
function foldObjectAssembly(ast) {
  const plans = [];
  const empties = /* @__PURE__ */ new Set();
  walk$1(ast, (n) => {
    if (n.type !== "BlockStatement") return;
    const l = n.body;
    for (let i = 0; i + 1 < l.length; i++) {
      const d = l[i], next = l[i + 1];
      if (!libExports.isVariableDeclaration(d) || !libExports.isExpressionStatement(next)) continue;
      const x = d.declarations[d.declarations.length - 1], to = libExports.isSequenceExpression(next.expression) ? next.expression.expressions : [next.expression];
      if (objectInit(x) && x.init.properties.length === 0 && to.every((a) => assemblyKey(a, x.id.name) !== null)) empties.add(x);
    }
  });
  traverseWhere(ast, (n) => empties.has(n), {
    VariableDeclarator(dp) {
      const id2 = dp.node.id;
      const init = dp.node.init;
      if (!libExports.isIdentifier(id2) || !libExports.isObjectExpression(init) || init.properties.length > 0) return;
      const decl = dp.parentPath;
      if (!decl?.isVariableDeclaration() || decl.node.declarations[decl.node.declarations.length - 1] !== dp.node) return;
      const block = decl.parentPath;
      if (!block?.isBlockStatement() || !block.parentPath?.isFunction() || typeof decl.key !== "number") return;
      const name = id2.name;
      const binding = dp.scope.getBinding(name);
      if (!binding || binding.path.node !== dp.node || binding.constantViolations.length > 0) return;
      const stmts = block.node.body;
      const props = [];
      const keys = [];
      let i = decl.key + 1;
      for (; i < stmts.length; i++) {
        const st = stmts[i];
        if (!libExports.isExpressionStatement(st)) break;
        const parts = libExports.isSequenceExpression(st.expression) ? st.expression.expressions : [st.expression];
        const ks = parts.map((a) => assemblyKey(a, name));
        if (ks.some((k) => k === null)) break;
        for (let j = 0; j < parts.length; j++) {
          const k = ks[j];
          const v = parts[j].right;
          if (keys.includes(k) || !(inertValue(v) || readsTable(v, name, dp.scope))) return;
          keys.push(k);
          props.push(libExports.objectProperty(/^[A-Za-z_$][\w$]*$/.test(k) && !RESERVED_KEY_WORDS.has(k) ? libExports.identifier(k) : libExports.stringLiteral(k), v));
        }
      }
      if (props.length === 0) return;
      const assembled = stmts.slice(decl.key + 1, i);
      const inside2 = (n) => assembled.some((x) => n.start != null && x.start != null && x.end != null && n.start >= x.start && n.end <= x.end);
      const valueRefs = binding.referencePaths.filter((r) => inside2(r.node) && !(r.parentPath?.isMemberExpression() && r.parentPath.parentPath?.isAssignmentExpression() && r.parentPath.parentPath.node.left === r.parentPath.node));
      const outsideRefs = binding.referencePaths.filter((r) => !inside2(r.node));
      let alias = null;
      const next = stmts[i];
      if (valueRefs.length === 0 && outsideRefs.length === 1 && libExports.isVariableDeclaration(next) && next.declarations.length === 1) {
        const ad = next.declarations[0];
        if (libExports.isIdentifier(ad.id) && libExports.isIdentifier(ad.init, { name }) && outsideRefs[0].node === ad.init) alias = ad;
      }
      plans.push({ name, decl: decl.node, dp: dp.node, block: block.node, assembled, props, keys, alias });
    }
  });
  const out = [];
  for (const p of plans) {
    const body = p.block.body;
    const di = body.indexOf(p.decl);
    if (di < 0 || p.assembled.some((x, k) => body[di + 1 + k] !== x)) continue;
    const init = p.dp.init;
    init.properties.push(...p.props);
    const first = p.assembled[0];
    const last = p.assembled[p.assembled.length - 1];
    let objectName = p.name;
    if (p.alias && body[di + 1 + p.assembled.length] && body[di + 1 + p.assembled.length].declarations?.[0] === p.alias) {
      p.alias.init = init;
      p.decl.declarations.pop();
      objectName = p.alias.id.name;
    }
    body.splice(di + 1, p.assembled.length);
    if (p.decl.declarations.length === 0) body.splice(di, 1);
    out.push({
      kind: "object-assembly",
      object: objectName,
      key: p.keys.slice(0, 6).join(",") + (p.keys.length > 6 ? ",…" : ""),
      range: { start: first.start ?? null, end: last.end ?? null },
      original: compact$2(first).slice(0, 120),
      replaced: "并入对象字面量 " + objectName + " = {…}（" + p.keys.length + " 个属性" + (objectName !== p.name ? "，去掉中间变量 " + p.name : "") + "）",
      objectRange: range$1(init),
      propertyRange: range$1(init)
    });
  }
  if (out.length) traverse$3.cache?.clear?.();
  return out;
}
function inlineReadOnlyObjects(ast) {
  freshScopes(ast);
  const applied = [...foldObjectAssembly(ast)];
  if (applied.length) traverse$3.cache?.clear?.();
  const rejected = [];
  const proven = [];
  const candidates = [];
  const used = /* @__PURE__ */ new Set();
  walk$1(ast, (n) => {
    if (n.type === "MemberExpression" && libExports.isIdentifier(n.object)) {
      const k = staticKey(n);
      if (k !== null) used.add(n.object.name + "." + k);
    }
  });
  const inUse = (n) => objectInit(n) && n.init.properties.some((p) => libExports.isObjectProperty(p) && !p.computed && (libExports.isIdentifier(p.key) ? used.has(n.id.name + "." + p.key.name) : libExports.isStringLiteral(p.key) && used.has(n.id.name + "." + p.key.value)));
  traverseWhere(ast, inUse, {
    VariableDeclarator(p) {
      if (inUse(p.node)) candidates.push(p);
    }
  });
  for (const declPath of candidates) {
    const name = declPath.node.id.name;
    const binding = declPath.scope.getBinding(name);
    if (!binding) continue;
    const info = { name, declPath, binding, props: /* @__PURE__ */ new Map() };
    const plainKeys = /* @__PURE__ */ new Map();
    for (const p of declPath.node.init.properties) {
      if (libExports.isObjectProperty(p) && !p.computed && (libExports.isIdentifier(p.key) || libExports.isStringLiteral(p.key))) {
        plainKeys.set(libExports.isIdentifier(p.key) ? p.key.name : p.key.value, p.value);
      }
    }
    const work = binding.referencePaths.filter((r) => {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
      const key = staticKey(m.node);
      const v = key === null ? void 0 : plainKeys.get(key);
      if (!v) return false;
      const callee = m.parentPath?.isCallExpression() && m.parentPath.node.callee === m.node;
      return callee ? proxySpecOf(v, declPath) !== null : isLiteralValue(v) && !isWriteContext(m);
    });
    if (work.length === 0) continue;
    const objectRange = range$1(declPath.node);
    const loc = { line: declPath.node.loc?.start.line ?? 0, column: declPath.node.loc?.start.column ?? -1 };
    try {
      prove(info);
    } catch (e) {
      if (!(e instanceof Reject$1)) throw e;
      rejected.push({ object: name, objectRange, ...loc, code: e.code, message: e.message });
      continue;
    }
    proven.push({ object: name, objectRange, ...loc, assumptions: OBJECT_ASSUMPTIONS });
    const depth = (p) => {
      let d = 0;
      for (let q = p; q; q = q.parentPath) d++;
      return d;
    };
    const target = (r) => {
      const m = r.parentPath;
      const c = m.parentPath;
      return c?.isCallExpression() && c.node.callee === m.node ? c : m;
    };
    const refs = work.map((r) => ({ r, d: depth(target(r)) })).sort((a, b) => b.d - a.d).map((x) => x.r);
    const attached2 = (p) => {
      const c = p.container;
      return !!c && (Array.isArray(c) ? c[p.key] === p.node : c[p.key] === p.node);
    };
    for (const r of refs) {
      const m = r.parentPath;
      if (!m.node || m.node.object !== r.node || !attached2(m)) continue;
      const key = staticKey(m.node);
      const entry = info.props.get(key);
      const call = m.parentPath;
      if (call?.isCallExpression() && call.node.callee === m.node) {
        const spec = proxySpecOf(entry.value, declPath);
        if (!spec || call.node.optional || !attached2(call)) continue;
        const args = call.node.arguments;
        if (args.length !== spec.params.length || !args.every((a) => libExports.isExpression(a))) continue;
        const argPaths = call.get("arguments");
        if (spec.params.some((p, i) => spec.conditional.has(p) && !isSafeArg(argPaths[i]))) continue;
        if (spec.params.some((p, i) => spec.typeofParams.has(p) && libExports.isIdentifier(args[i]) && !argPaths[i].scope.getBinding(args[i].name))) continue;
        const before = { range: range$1(call.node), original: compact$2(call.node) };
        const next = instantiate(spec, args);
        call.replaceWith(next);
        applied.push({ kind: "object-proxy-call", object: name, key, range: before.range, original: before.original, replaced: compact$2(next), objectRange, propertyRange: range$1(entry.prop) });
      } else if (isLiteralValue(entry.value)) {
        const before = { range: range$1(m.node), original: compact$2(m.node) };
        const next = stripLoc(libExports.cloneNode(entry.value, true));
        m.replaceWith(next);
        applied.push({ kind: "object-constant", object: name, key, range: before.range, original: before.original, replaced: compact$2(next), objectRange, propertyRange: range$1(entry.prop) });
      }
    }
  }
  return { applied, rejected, proven };
}
const id = (n, name) => libExports.isIdentifier(n, { name });
const distinct = (...xs) => new Set(xs).size === xs.length && !xs.includes("arguments");
const numeric = (n) => libExports.isNumericLiteral(n) && Number.isSafeInteger(n.value) ? n.value : null;
function memo(b) {
  const fn = b.path.node;
  if (!libExports.isFunctionDeclaration(fn) || !fn.id || fn.async || fn.generator || fn.body.body.length !== 2 || b.kind !== "hoisted" || !libExports.isFunction(b.scope.block) || b.path.parent !== b.scope.block.body) return null;
  const [decl, ret] = fn.body.body;
  if (!libExports.isVariableDeclaration(decl) || decl.declarations.length !== 1 || !libExports.isReturnStatement(ret) || !libExports.isCallExpression(ret.argument)) return null;
  const { id: local, init } = decl.declarations[0], { callee, arguments: args } = ret.argument;
  if (!libExports.isIdentifier(local) || !init || !libExports.isAssignmentExpression(callee, { operator: "=" }) || !id(callee.left, fn.id.name) || b.constantViolations.length !== 1 || b.constantViolations[0].node !== callee) return null;
  const inner = callee.right;
  if (!libExports.isFunctionExpression(inner) || inner.id || inner.async || inner.generator || inner.body.body.length !== 1 || !libExports.isReturnStatement(inner.body.body[0]) || !fn.params.every((p) => libExports.isIdentifier(p)) || !inner.params.every((p) => libExports.isIdentifier(p))) return null;
  const params = fn.params.map((p) => p.name), names = inner.params.map((p) => p.name);
  if (!distinct(fn.id.name, local.name, ...params) || !distinct(local.name, ...names) || names.length !== params.length || args.length !== params.length || !params.every((p, i) => id(args[i], p))) return null;
  return { init, local: local.name, names, result: inner.body.body[0].argument };
}
function localCallsOnly(root) {
  const aliases = /* @__PURE__ */ new Set([root]);
  for (const b of aliases) for (const ref of b.referencePaths) {
    const p = ref.parentPath;
    if (!p) return false;
    if (libExports.isCallExpression(p.node) && p.node.callee === ref.node && p.node.arguments.length === 1 && numeric(p.node.arguments[0]) !== null) continue;
    if (!libExports.isVariableDeclarator(p.node) || p.node.init !== ref.node || !libExports.isIdentifier(p.node.id)) return false;
    const alias = p.scope.getBinding(p.node.id.name);
    if (!alias?.constant || alias.path.node !== p.node || !["var", "let", "const"].includes(alias.kind)) return false;
    aliases.add(alias);
  }
  return true;
}
function startsBody(call, decoder) {
  const seq = call.parentPath;
  const statement = seq?.isSequenceExpression() && call.key === 0 ? seq.parentPath : seq;
  const fn = decoder.scope.block;
  if (!statement?.isExpressionStatement() || !libExports.isFunction(fn) || !libExports.isBlockStatement(fn.body) || statement.parent !== fn.body || !fn.params.every((p) => libExports.isIdentifier(p)) || typeof statement.key !== "number") return false;
  return fn.body.body.slice(0, statement.key).every((s) => libExports.isFunctionDeclaration(s) || libExports.isVariableDeclaration(s) && s.declarations.every((d) => libExports.isIdentifier(d.id) && (!d.init || id(d.init, decoder.identifier.name))));
}
function shiftsLeft(s, name) {
  if (!libExports.isExpressionStatement(s) || !libExports.isCallExpression(s.expression)) return false;
  const m = s.expression.callee;
  return libExports.isMemberExpression(m) && !m.computed && id(m.property, "push") && id(rotationTarget(s.expression), name);
}
function rotation(call, decoder, table, base, budget) {
  const n = call.node;
  if (!libExports.isCallExpression(n) || n.arguments.length !== 1 || !libExports.isFunctionExpression(n.callee) || !startsBody(call, decoder)) return null;
  const fn = n.callee, param = fn.params[0], loop = fn.body.body[0];
  if (fn.async || fn.generator || fn.id || fn.params.length !== 1 || !libExports.isIdentifier(param) || fn.body.body.length !== 1 || !libExports.isForStatement(loop) || loop.test || loop.update || !libExports.isVariableDeclaration(loop.init) || loop.init.declarations.length !== 2) return null;
  const [d, a] = loop.init.declarations;
  if (!libExports.isIdentifier(d.id) || !libExports.isIdentifier(a.id) || !id(d.init, decoder.identifier.name) || !libExports.isCallExpression(a.init) || a.init.arguments.length || !id(a.init.callee, param.name) || !distinct(param.name, d.id.name, a.id.name, decoder.identifier.name, "parseInt") || call.scope.getBinding("parseInt")) return null;
  const body = libExports.isBlockStatement(loop.body) && loop.body.body.length === 1 ? loop.body.body[0] : loop.body;
  if (!libExports.isTryStatement(body) || body.finalizer || !body.handler || body.block.body.length !== 2 || body.handler.body.body.length !== 1 || body.handler.param && (!libExports.isIdentifier(body.handler.param) || body.handler.param.name === a.id.name)) return null;
  const [guard, shift] = body.block.body;
  if (!libExports.isIfStatement(guard) || guard.alternate || !libExports.isBreakStatement(guard.consequent) || guard.consequent.label || !libExports.isBinaryExpression(guard.test) || !["===", "=="].includes(guard.test.operator) || !shiftsLeft(shift, a.id.name) || !shiftsLeft(body.handler.body.body[0], a.id.name)) return null;
  const read = d.id.name, values = table.map((s) => Number.parseInt(s));
  function number(x, pos, depth = 0) {
    if (--budget.left < 0 || depth > 48) return NaN;
    if (libExports.isNumericLiteral(x)) return x.value;
    if (libExports.isUnaryExpression(x) && (x.operator === "-" || x.operator === "+")) return (x.operator === "-" ? -1 : 1) * number(x.argument, pos, depth + 1);
    if (libExports.isBinaryExpression(x)) {
      const l = number(x.left, pos, depth + 1), r = number(x.right, pos, depth + 1);
      switch (x.operator) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return l / r;
      }
    }
    if (libExports.isCallExpression(x) && id(x.callee, "parseInt") && x.arguments.length === 1) {
      const arg = x.arguments[0];
      if (libExports.isCallExpression(arg) && id(arg.callee, read) && arg.arguments.length === 1) {
        const idx = numeric(arg.arguments[0]);
        if (idx !== null && idx >= base && idx - base < values.length) return values[(idx - base + pos) % values.length];
      }
    }
    return NaN;
  }
  for (let pos = 0; pos < table.length && budget.left > 0; pos++) {
    const left = number(guard.test.left, pos), right = number(guard.test.right, pos);
    if (Number.isFinite(left) && left === right) return pos;
  }
  return null;
}
function tableRotationOffset(call, decoder, table, base, budget = { left: 1e6 }) {
  return rotation(call, decoder, table, base, budget);
}
function buildLookup(b, budget) {
  const d = memo(b);
  if (!d || !d.names.length || !libExports.isCallExpression(d.init) || d.init.arguments.length || !libExports.isIdentifier(d.init.callee) || !libExports.isMemberExpression(d.result) || !d.result.computed || !id(d.result.object, d.local)) return null;
  const index = d.result.property;
  if (!libExports.isAssignmentExpression(index, { operator: "-=" }) || !id(index.left, d.names[0])) return null;
  const factoryName = d.init.callee;
  const base = numeric(index.right), factory = b.path.scope.getBinding(factoryName.name);
  if (base === null || !factory || factory.scope !== b.scope || factory.referencePaths.length !== 2) return null;
  const f = memo(factory);
  if (!f || f.names.length || !id(f.result, f.local) || !libExports.isArrayExpression(f.init) || !f.init.elements.length || f.init.elements.length > 65536 || !f.init.elements.every((x) => libExports.isStringLiteral(x))) return null;
  const arg = factory.referencePaths.find((r) => r.node !== factoryName);
  if (!arg?.parentPath || arg.listKey !== "arguments" || arg.key !== 0 || !localCallsOnly(b) || someNode(b.scope.block, (x) => libExports.isWithStatement(x) || libExports.isCallExpression(x) && id(x.callee, "eval"))) return null;
  const table = f.init.elements.map((x) => x.value);
  const offset = rotation(arg.parentPath, b, table, base, budget);
  if (offset === null) return null;
  return (i) => i >= base && i - base < table.length ? table[(i - base + offset) % table.length] : void 0;
}
class DispatchOrders {
  lookups = /* @__PURE__ */ new Map();
  objects = /* @__PURE__ */ new Map();
  order = new RunOrder();
  budget = { left: 1e6 };
  lookup(b, at2, depth) {
    if (!b || depth > 16) return null;
    if (libExports.isVariableDeclarator(b.path.node) && libExports.isIdentifier(b.path.node.init)) {
      const w = singleWrite(b);
      if (!w || !this.order.after(w, at2)) return null;
      return this.lookup(b.path.scope.getBinding(b.path.node.init.name), b.path, depth + 1);
    }
    if (!this.lookups.has(b)) this.lookups.set(b, buildLookup(b, this.budget));
    return this.lookups.get(b) ?? null;
  }
  text(n, at2, depth = 0) {
    if (depth > 12 || --this.budget.left < 0) return;
    if (libExports.isStringLiteral(n)) return n.value;
    if (libExports.isCallExpression(n) && libExports.isIdentifier(n.callee) && n.arguments.length === 1) {
      const index = numeric(n.arguments[0]);
      if (index !== null) return this.lookup(at2.scope.getBinding(n.callee.name), at2, 0)?.(index);
    }
    if (!libExports.isMemberExpression(n) || !libExports.isIdentifier(n.object)) return;
    const key = n.computed ? this.text(n.property, at2, depth + 1) : libExports.isIdentifier(n.property) ? n.property.name : void 0;
    const b = at2.scope.getBinding(n.object.name);
    if (!b || key === void 0) return;
    if (!this.objects.has(b)) this.objects.set(b, readOnlyProperties(b));
    const value = this.objects.get(b)?.get(key)?.value;
    if (value) return this.text(value, b.path, depth + 1);
  }
  resolve(decl, sw) {
    const n = decl.node;
    if (!libExports.isVariableDeclarator(n) || !libExports.isCallExpression(n.init) || n.init.arguments.length !== 1 || !libExports.isStringLiteral(n.init.arguments[0], { value: "|" }) || !libExports.isMemberExpression(n.init.callee)) return null;
    const method = n.init.callee;
    if (method.computed ? this.text(method.property, decl) !== "split" : !id(method.property, "split")) return null;
    const text = this.text(method.object, decl);
    if (!text || text.length > 65536) return null;
    const keys = text.split("|"), seen = new Set(keys);
    return keys.length === sw.cases.length && seen.size === keys.length && sw.cases.every((c) => libExports.isStringLiteral(c.test) && seen.has(c.test.value)) ? keys : null;
  }
}
const DISPATCH_ASSUMPTIONS = [
  "页面没有改写 String.prototype.split 与数组下标读取：字面量 split 得到按分隔符切开的普通数组，越界下标读到 undefined"
];
const range = (n) => ({
  start: n && typeof n.start === "number" ? n.start : null,
  end: n && typeof n.end === "number" ? n.end : null
});
class Reject2 extends Error {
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
function analyse(loopPath, sw, disc, orders) {
  const loop = loopPath.node;
  if (libExports.isForStatement(loop) && loop.update) throw new Reject2("loop-shape", "for 循环带更新表达式");
  if (!isTruthyConstant(loop.test)) throw new Reject2("loop-shape", "循环条件不是恒真的字面量");
  const body = loop.body;
  if (body.body.length !== 2 || body.body[0] !== sw || !libExports.isBreakStatement(body.body[1]) || body.body[1].label) {
    throw new Reject2("loop-shape", "循环体不是「switch + 一条 break」：调度表读完后的行为无法确定");
  }
  if (loopPath.parentPath && loopPath.parentPath.isLabeledStatement()) throw new Reject2("labeled-loop", "循环带标签，可能被内部的带标签跳转引用");
  const container = loopPath.parentPath?.node;
  const inList = loopPath.inList && (libExports.isBlockStatement(container) || libExports.isProgram(container) || libExports.isSwitchCase(container));
  const statementSlot = !loopPath.inList && (libExports.isIfStatement(container) && (loopPath.key === "consequent" || loopPath.key === "alternate") || libExports.isLoop(container) && loopPath.key === "body");
  if (!inList && !statementSlot) throw new Reject2("not-in-statement-list", "循环不在语句列表里，也不是 if / 循环的语句体，无法展开");
  const prop = disc.property;
  if (prop.operator !== "++" || prop.prefix || !libExports.isIdentifier(prop.argument)) throw new Reject2("dispatcher-shape", "调度下标不是后置自增 I++");
  const orderName = disc.object.name;
  const indexName = prop.argument.name;
  if (orderName === indexName) throw new Reject2("dispatcher-shape", "调度表与下标是同一个变量");
  const orderBinding = loopPath.scope.getBinding(orderName);
  const indexBinding = loopPath.scope.getBinding(indexName);
  if (!orderBinding || !orderBinding.path.isVariableDeclarator()) throw new Reject2("order-not-literal", "调度表 " + orderName + " 不是变量声明");
  if (!indexBinding || !indexBinding.path.isVariableDeclarator()) throw new Reject2("index-rewritten", "下标 " + indexName + " 不是变量声明");
  const orderDecl = orderBinding.path.node;
  const literal = literalSplit(orderDecl.init);
  const orderTable = literal ?? orders.resolve(orderBinding.path, sw);
  if (!orderTable) throw new Reject2("order-not-literal", "调度表 " + orderName + " 的初值不是字符串字面量的 split");
  if (indexBinding.kind === "const") throw new Reject2("index-rewritten", "下标 " + indexName + " 是 const：原程序的 " + indexName + "++ 会抛 TypeError");
  const indexDecl = indexBinding.path.node;
  const idx = indexDecl.init;
  if (!libExports.isNumericLiteral(idx) || !Number.isInteger(idx.value) || idx.value < 0) throw new Reject2("index-rewritten", "下标 " + indexName + " 的初值不是非负整数字面量");
  const orderWrites = orderBinding.constantViolations.filter((p) => p.node !== orderDecl);
  if (orderWrites.length > 0) throw new Reject2("order-rewritten", "调度表 " + orderName + " 在别处被重新赋值");
  if (orderBinding.referencePaths.length !== 1 || orderBinding.referencePaths[0].node !== disc.object) {
    throw new Reject2("order-rewritten", "调度表 " + orderName + " 在调度处之外还被读取（可能被改写或外泄）");
  }
  const indexWrites = indexBinding.constantViolations.filter((p) => p.node !== prop && p.node !== indexDecl);
  const indexReads = indexBinding.referencePaths.filter((p) => p.node !== prop.argument);
  if (indexWrites.length > 0 || indexReads.length > 0 || !indexBinding.constantViolations.some((p) => p.node === prop)) {
    throw new Reject2("index-rewritten", "下标 " + indexName + " 在调度处之外还被读写");
  }
  for (const b of [orderBinding, indexBinding]) {
    if (libExports.isProgram(b.scope.block) && b.scope.block.sourceType !== "module") {
      throw new Reject2("global-binding", b.identifier.name + " 声明在脚本顶层，是全局变量，别的脚本可能读写");
    }
    const declStmt = b.path.parentPath;
    if (!declStmt || !declStmt.isVariableDeclaration()) throw new Reject2("declaration-not-before", "找不到 " + b.identifier.name + " 的声明语句");
    const inForInit = libExports.isForStatement(loop) && loop.init === declStmt.node;
    const earlierSibling = !!inList && declStmt.parentPath === loopPath.parentPath && declStmt.listKey === loopPath.listKey && typeof declStmt.key === "number" && typeof loopPath.key === "number" && declStmt.key < loopPath.key;
    if (!inForInit && !earlierSibling) {
      throw new Reject2("declaration-not-before", b.identifier.name + " 的声明不在循环之前的同一语句列表里，进入循环时不一定是初值");
    }
    if (scopeHasEvalOrWith(b.scope.block)) throw new Reject2("eval-or-with", "所在作用域里有 with 或直接 eval，绑定分析不可信");
  }
  const keyIndex = /* @__PURE__ */ new Map();
  sw.cases.forEach((c, i) => {
    if (!c.test) throw new Reject2("default-case", "switch 有 default：读完调度表后会进入 default");
    if (!libExports.isStringLiteral(c.test)) throw new Reject2("case-test-not-string", "case 的判定值不是字符串字面量");
    if (keyIndex.has(c.test.value)) throw new Reject2("duplicate-case", 'case "' + c.test.value + '" 出现了两次');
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
    if (visited.has(ci)) throw new Reject2("case-repeated", 'case "' + key + '" 被执行了不止一次');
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
    else throw new Reject2("fallthrough", 'case "' + key + '" 没有以 continue / break / return / throw 结尾，会贯穿到下一项');
    const keep = term === "continue" || term === "break" ? cons.slice(0, -1) : cons;
    for (const s of keep) {
      if (isLexicalTopLevel(s)) throw new Reject2("lexical-declaration", 'case "' + key + '" 顶层有 let / const / class / 函数声明，移到外层会改变作用域');
      if (libExports.isExpressionStatement(s) && libExports.isStringLiteral(s.expression)) throw new Reject2("directive-like", 'case "' + key + '" 里有单独的字符串语句，展开后可能成为指令序言');
      if (hasEscapingJump(s)) throw new Reject2("jump-unknown", 'case "' + key + '" 里有指向本循环或本 switch 的 break / continue，跳转效果无法确定');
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
      throw new Reject2("dead-case-declaration", 'case "' + c.test.value + '" 没被执行，但顶层有 let / const / class 声明：它在整个 switch 块里遮蔽外层同名变量，删掉会改变名字解析');
    }
    if (c.consequent.some(hasHoistedDeclaration)) {
      throw new Reject2("dead-case-declaration", 'case "' + c.test.value + '" 没被执行，但里面有 var / 函数声明，删掉会改变变量提升');
    }
  }
  if (!literal && dropped.length) throw new Reject2("order-not-literal", "间接顺序表没有执行到所有分支");
  return { loopPath, indirect: !literal, orderTable, startIndex: idx.value, executed, exit, segments, dropped, orderBinding, indexBinding, asBlock: !inList };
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
    assumptions: plan.indirect ? [...DISPATCH_ASSUMPTIONS, ...OBJECT_ASSUMPTIONS, "局部顺序表使用标准的 parseInt、数组 push 和 shift"] : DISPATCH_ASSUMPTIONS,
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
function dispatchOf(loop) {
  if (!libExports.isBlockStatement(loop.body)) return null;
  const sw = loop.body.body.find((s) => libExports.isSwitchStatement(s));
  const disc = sw?.discriminant;
  if (!sw || !libExports.isMemberExpression(disc) || !disc.computed || !libExports.isIdentifier(disc.object) || !libExports.isUpdateExpression(disc.property)) return null;
  return { sw, disc };
}
function unflattenFixedDispatchers(ast) {
  freshScopes(ast);
  const applied = [];
  const rejected = [];
  const orders = new DispatchOrders();
  const seen = /* @__PURE__ */ new WeakSet();
  const onLoop = (path) => {
    const loop = path.node;
    if (seen.has(loop)) return;
    seen.add(loop);
    const d = dispatchOf(loop);
    if (!d) return;
    try {
      applied.push(apply(analyse(path, d.sw, d.disc, orders)));
    } catch (e) {
      if (!(e instanceof Reject2)) throw e;
      rejected.push({ loop: range(loop), line: loop.loc?.start.line ?? 0, column: loop.loc?.start.column ?? -1, code: e.code, message: e.message });
    }
  };
  traverseWhere(ast, (n) => (n.type === "WhileStatement" || n.type === "ForStatement") && dispatchOf(n) !== null, {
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
  traverse$3(ast, {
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
  traverse$3(ast, {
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
    const src = script.source;
    const pieces = [];
    let tail = src.length;
    for (const c of sorted) {
      let text;
      try {
        text = generateLiteral(c.value);
      } catch (err) {
        rejected.push(rejectionOf(c, [{ code: "literal-generation-failed", message: `字面量生成失败: ${err}` }]));
        continue;
      }
      const original = src.slice(c.start, c.end);
      pieces.push(src.slice(c.end, tail), text);
      tail = c.start;
      done.push({ candidate: c, record: { scriptId: c.scriptId, groupId: c.groupId, position: c.position, original, replaced: text, start: c.start, end: c.end } });
    }
    pieces.push(src.slice(0, tail));
    const modified = pieces.reverse().join("");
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
  const result = libExports$1.generate(node, { concise: true, jsescOption: { minimal: true } });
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
const CURRENT_HOSTS = /* @__PURE__ */ new Set(["window", "globalThis", "self", "frames"]);
const HOSTS = /* @__PURE__ */ new Set([...CURRENT_HOSTS, "top", "parent"]);
const CODE = /* @__PURE__ */ new Set(["eval", "Function", "setTimeout", "setInterval"]);
const identity = (scope, name) => scope.getBinding(name) ?? name;
const global = (s) => typeof s === "string" || s.scope.path.isProgram();
const keyOf$2 = (m) => !m.computed && libExports.isIdentifier(m.property) ? m.property.name : libExports.isStringLiteral(m.property) ? m.property.value : null;
function installsFunctionsOnly(p) {
  const { callee, arguments: args } = p.node;
  if (args.length || !libExports.isFunctionExpression(callee) || callee.async || callee.generator || !callee.params.every((x) => libExports.isIdentifier(x))) return false;
  const scope = p.get("callee").scope;
  return callee.body.body.every((s) => {
    if (libExports.isFunctionDeclaration(s) || libExports.isEmptyStatement(s)) return true;
    if (!libExports.isExpressionStatement(s) || !libExports.isAssignmentExpression(s.expression, { operator: "=" })) return false;
    const { left, right } = s.expression;
    return libExports.isMemberExpression(left, { computed: false }) && libExports.isIdentifier(left.property) && left.property.name !== "__proto__" && libExports.isIdentifier(left.object) && CURRENT_HOSTS.has(left.object.name) && !scope.getBinding(left.object.name) && (libExports.isFunctionExpression(right) || libExports.isArrowFunctionExpression(right));
  });
}
function executionOrder(body, initializers) {
  const items = [];
  const append = (n) => {
    if (libExports.isExpressionStatement(n)) append(n.expression);
    else if (libExports.isSequenceExpression(n)) n.expressions.forEach(append);
    else if (libExports.isVariableDeclaration(n)) n.declarations.forEach(append);
    else items.push(n);
  };
  body.body.forEach(append);
  const index = new Map(items.map((n, i) => [n, i]));
  const inert = (x) => !x || libExports.isIdentifier(x) || libExports.isFunctionExpression(x) || libExports.isArrowFunctionExpression(x) || libExports.isLiteral(x) && !libExports.isTemplateLiteral(x);
  const firstEffect = items.findIndex((n) => {
    if (libExports.isFunctionDeclaration(n) || libExports.isEmptyStatement(n) || initializers.has(n)) return false;
    const v = libExports.isVariableDeclarator(n) && libExports.isIdentifier(n.id) ? n.init : libExports.isAssignmentExpression(n, { operator: "=" }) && libExports.isIdentifier(n.left) ? n.right : n;
    return !inert(v) && !(libExports.isObjectExpression(v) && v.properties.every((p) => libExports.isObjectProperty(p) && !p.computed && inert(p.value)));
  });
  return { items, index, firstEffect };
}
const declared = (p) => (p.isExportNamedDeclaration() || p.isExportDefaultDeclaration()) && p.node.declaration ? p.get("declaration") : p;
function after(read, order, at2, early, rotation2 = -1) {
  for (let p = read; p; p = p.parentPath) {
    const i = order.index.get(p.node);
    if (i === void 0) continue;
    if (i <= at2) return false;
    const effect = order.firstEffect;
    const fn = declared(p);
    if (!fn.isFunctionDeclaration()) return true;
    if (effect < 0 || effect > at2 || effect === rotation2 && at2 === rotation2 + 1) return true;
    const may = early(fn, order, at2);
    return typeof may === "string" ? may : !may;
  }
  return false;
}
function functionOf(arg, scope) {
  if (libExports.isFunction(arg)) return arg;
  if (!libExports.isIdentifier(arg)) return;
  const seen = /* @__PURE__ */ new Set();
  let b = scope.getBinding(arg.name);
  while (b?.constant && !seen.has(b)) {
    seen.add(b);
    if (b.path.isFunctionDeclaration()) return b.path.node;
    if (!b.path.isVariableDeclarator()) return;
    const init = b.path.node.init;
    if (!libExports.isIdentifier(init)) return libExports.isFunction(init) ? init : void 0;
    b = b.path.scope.getBinding(init.name);
  }
}
function dynamicCode(p, name, risks) {
  const parent = p.parentPath;
  const callee = parent?.isSequenceExpression() && parent.node.expressions.at(-1) === p.node ? parent : p;
  const up = callee.parentPath;
  const direct = name === "eval" && p.isIdentifier() && up?.isCallExpression() && up.node.callee === p.node;
  const scope = direct ? p.scope : null;
  const unknown = () => {
    risks.push({ scope, names: null, reason: name + " 的动态代码无法确定", ...scope ? {} : { open: true } });
  };
  if (!(up?.isCallExpression() || up?.isOptionalCallExpression() || up?.isNewExpression()) || up.node.callee !== callee.node) {
    if (up?.isMemberExpression() && up.node.object === callee.node && keyOf$2(up.node) === "prototype") return;
    if (!up?.isUnaryExpression({ operator: "typeof" }) && !up?.isBinaryExpression() && !up?.isExpressionStatement()) unknown();
    return;
  }
  const args = up.node.arguments;
  if (!args.length || (name === "setTimeout" || name === "setInterval") && functionOf(args[0], p.scope)) return;
  const names = /* @__PURE__ */ new Set();
  for (const a of name === "Function" ? args : args.slice(0, 1)) {
    const text = libExports.isStringLiteral(a) ? a.value : libExports.isTemplateLiteral(a) && !a.expressions.length ? a.quasis[0].value.cooked : null;
    if (text == null) return unknown();
    const info = evalStringInfo(text);
    if (info.unknown || [...info.names].some((x) => CODE.has(x)) || /(?:window|globalThis|self|top|parent|frames|this)\s*\[(?!\s*(?:'[^'\\]*'|"[^"\\]*")\s*\])/.test(text)) return unknown();
    for (const n of info.names) names.add(n);
    for (const m of text.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) names.add(m[0]);
  }
  risks.push({ scope, names, reason: name + " 的字符串引用了相关名字" });
}
function hostSelfAssignment(a) {
  const { left, right } = a.node;
  if (!libExports.isIdentifier(left) || !HOSTS.has(left.name) || a.scope.getBinding(left.name)) return false;
  const sameHost = libExports.isThisExpression(right) ? CURRENT_HOSTS.has(left.name) : libExports.isIdentifier(right, { name: left.name });
  if (!sameHost) return false;
  let stmt = a.parentPath;
  while (stmt?.isSequenceExpression()) stmt = stmt.parentPath;
  return !!stmt?.isExpressionStatement() && stmt.parentPath.isProgram({ sourceType: "script" });
}
function hostUse(p, risks, properties, set) {
  const up = p.parentPath;
  if (!up) return;
  if (up.isSequenceExpression() && up.node.expressions.at(-1) === p.node) return hostUse(up, risks, properties, set);
  const unknown = () => {
    risks.push({ scope: null, names: null, reason: "全局对象被传出或使用了动态键", open: true });
  };
  if ((up.isMemberExpression() || up.isOptionalMemberExpression()) && up.node.object === p.node) {
    const key = keyOf$2(up.node);
    if (key === null) return unknown();
    if (HOSTS.has(key)) return hostUse(up, risks, properties, set);
    if (CODE.has(key)) dynamicCode(up, key, risks);
    properties.set(key, "通过全局对象访问了 " + key);
    if (isWriteContext(up)) set.add(key);
  } else if ((up.isCallExpression() || up.isNewExpression()) && up.node.arguments.includes(p.node)) {
    const [obj, key] = up.node.arguments;
    const fn = up.node.callee;
    if (obj === p.node && libExports.isMemberExpression(fn) && libExports.isIdentifier(fn.object) && ["Object", "Reflect"].includes(fn.object.name) && ["defineProperty", "getOwnPropertyDescriptor", "deleteProperty", "set", "get", "has"].includes(keyOf$2(fn) ?? "") && libExports.isStringLiteral(key)) {
      properties.set(key.value, "通过全局对象访问了 " + key.value);
      if (!/^(?:get|has)/.test(keyOf$2(fn))) set.add(key.value);
    } else unknown();
  } else if (up.isVariableDeclarator() || up.isAssignmentExpression() || up.isReturnStatement() || up.isSpreadElement() || up.isObjectProperty() || up.isArrayExpression() || up.isOptionalCallExpression()) unknown();
}
function nameStability(ast, globals, names, targets, collect) {
  freshScopes(ast);
  const implicit = new Map(globals.map((g) => [g.id, g]));
  const refs = /* @__PURE__ */ new Map();
  const writes = /* @__PURE__ */ new Map();
  const shadowed = /* @__PURE__ */ new Set();
  const argsUsed = /* @__PURE__ */ new Set();
  const unsafeReceivers = /* @__PURE__ */ new Set();
  const risks = [];
  const properties = /* @__PURE__ */ new Map();
  const setProperties = /* @__PURE__ */ new Set();
  const initializers = /* @__PURE__ */ new Set();
  const orders = /* @__PURE__ */ new Map();
  function orderOf(body) {
    if (!orders.has(body)) orders.set(body, executionOrder(body, initializers));
    return orders.get(body);
  }
  function initialized(s, c, at2) {
    if (typeof s === "string" || s.kind !== "var") return true;
    const d = s.path;
    if (!d.isVariableDeclarator() || !libExports.isIdentifier(d.node.id)) return false;
    if (!d.node.init) return true;
    const parent = d.parentPath.parentPath;
    if (!(parent?.isProgram() || parent?.isBlockStatement())) return false;
    const order = orderOf(parent.node);
    const start = order.index.get(d.node);
    if (start === void 0) return false;
    return c.body === parent.node ? start < at2 : after(c.path, order, start, mayRunEarly) === true;
  }
  function assigned(p, id2, value) {
    if (!libExports.isIdentifier(id2) || !value || !names.has(id2.name)) return;
    const symbol = identity(p.scope, id2.name);
    const stmt = p.getStatementParent();
    if (!stmt || !stmt.inList || !(stmt.parentPath.isProgram() || stmt.parentPath.isBlockStatement())) return;
    if (typeof symbol === "string" && (!implicit.has(id2) || p.isInStrictMode())) return;
    const inner = typeof symbol === "string" && !stmt.parentPath.isProgram();
    if (typeof symbol !== "string" && !["var", "let", "const"].includes(symbol.kind)) return;
    collect({ id: id2, init: p.node, path: p, symbol, scope: p.scope, body: stmt.parentPath.node, afterRotation: !!implicit.get(id2)?.afterRotation, ...inner ? { inner } : {} }, value);
  }
  const wanted = (n) => libExports.isThisExpression(n) || libExports.isWithStatement(n) || libExports.isIdentifier(n) && (names.has(n.name) || targets.has(n.name) || HOSTS.has(n.name) || CODE.has(n.name) || n.name === "arguments");
  traverseWhere(ast, wanted, {
    VariableDeclarator(p) {
      assigned(p, p.node.id, p.node.init);
    },
    AssignmentExpression(p) {
      if (p.node.operator !== "=") return;
      if (hostSelfAssignment(p)) initializers.add(p.node);
      else assigned(p, p.node.left, p.node.right);
    },
    CallExpression(p) {
      if (libExports.isFunctionExpression(p.node.callee) && p.scope.path.isProgram() && installsFunctionsOnly(p)) initializers.add(p.node);
    },
    WithStatement(p) {
      risks.push({ scope: p.scope, names: null, reason: "with 使名字解析不确定" });
    },
    ThisExpression(p) {
      const owner = p.findParent((x) => x.isFunction() && !x.isArrowFunctionExpression() || x.isClass());
      if (!owner) {
        if (!initializers.has(p.parent)) hostUse(p, risks, properties, setProperties);
        return;
      }
      const m = p.parentPath;
      if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== p.node) {
        unsafeReceivers.add(owner.node);
        return;
      }
      const up = m.parentPath;
      if (isWriteContext(m) || (up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === m.node) unsafeReceivers.add(owner.node);
      if ((owner.isFunctionDeclaration() || owner.isFunctionExpression()) && !owner.isInStrictMode() && keyOf$2(m.node) !== null) hostUse(p, risks, properties, setProperties);
    },
    Identifier(p) {
      const n = p.node, name = n.name;
      if (!wanted(n)) return;
      const b = p.scope.getBinding(name);
      const s = b ?? name;
      if (b && b.identifier === n && b.scope.parent) shadowed.add(identity(b.scope.parent, name));
      if (!b && p.isBindingIdentifier()) {
        if (!writes.has(s)) writes.set(s, []);
        writes.get(s).push(n);
      }
      if (!p.isReferencedIdentifier()) return;
      if (!b && HOSTS.has(name) && !initializers.has(p.parent)) hostUse(p, risks, properties, setProperties);
      if (!b && CODE.has(name)) dynamicCode(p, name, risks);
      if (!b && name === "arguments") {
        const fn = p.findParent((x) => x.isFunction() && !x.isArrowFunctionExpression());
        if (fn) argsUsed.add(fn.scope);
      }
      if (!names.has(name)) return;
      if (!refs.has(s)) refs.set(s, []);
      refs.get(s).push(p);
    }
  });
  function outside(s, name) {
    if (global(s) && properties.has(name)) return { reason: properties.get(name), open: false };
    let open;
    for (const r of risks) {
      if (r.names && !r.names.has(name) || !(r.scope ? identity(r.scope, name) === s : global(s))) continue;
      if (!r.open) return { reason: r.reason, open: false };
      open ??= r.reason;
    }
    return open === void 0 ? void 0 : { reason: open, open: true };
  }
  function mayRunEarly(fn, order, at2, seen = /* @__PURE__ */ new Set()) {
    const name = fn.node.id?.name;
    const binding = name ? fn.parentPath.scope.getBinding(name) : void 0;
    if (!name || !binding) return true;
    if (seen.has(binding)) return false;
    seen.add(binding);
    const out = outside(binding, name);
    if (out && !out.open) return true;
    let doubt = out?.reason;
    for (const r of binding.referencePaths) {
      let top = r;
      while (top && !order.index.has(top.node)) top = top.parentPath;
      if (!top) return true;
      if (top.isExportDeclaration() && (r === top || r.parentPath === top || r.parentPath?.isExportSpecifier())) continue;
      const user = declared(top);
      if (!user.isFunctionDeclaration()) {
        if (order.index.get(top.node) <= at2) return true;
        continue;
      }
      const via = mayRunEarly(user, order, at2, seen);
      if (via === true) return true;
      if (via) doubt ??= via;
    }
    return doubt ?? false;
  }
  function risk(s, init) {
    const reason = shadowed.has(s) ? (typeof s === "string" ? s : s.identifier.name) + " 存在同名遮蔽" : rewritten(s, init);
    return reason ? { reason, open: false } : outside(s, typeof s === "string" ? s : s.identifier.name);
  }
  function rewritten(s, init) {
    const name = typeof s === "string" ? s : s.identifier.name;
    if (typeof s === "string") {
      if (writes.get(s)?.some((n) => n !== init?.id)) return name + " 被重新赋值或删除";
    } else if (init) {
      if (libExports.isAssignmentExpression(init.init) && (!s.path.isVariableDeclarator() || s.path.node.init)) return name + " 被重新赋值";
      if (s.kind === "module" || s.kind === "param" && argsUsed.has(s.scope)) return name + " 是动态绑定或形参可经 arguments 改写";
      if (s.constantViolations.some((v) => v.node !== init.init)) return name + " 被重新赋值";
    } else {
      if (s.kind === "module" || s.kind === "param" && argsUsed.has(s.scope)) return name + " 是动态绑定或形参可经 arguments 改写";
      if (s.constantViolations.length) return name + " 被重新赋值";
    }
  }
  const ready = (read, order, at2, rotation2 = -1) => after(read, order, at2, mayRunEarly, rotation2);
  const setOnHost = (s) => global(s) && setProperties.has(typeof s === "string" ? s : s.identifier.name);
  return { refs, unsafeReceivers, orderOf, initialized, rewritten, outside, setOnHost, risk, ready };
}
const empty = (n) => libExports.isObjectExpression(n) && !n.properties.length;
const elsewhere = (read, init) => {
  const fn = read.getFunctionParent();
  return !!fn && !init.findParent((p) => p === fn || p.node === fn.node);
};
const namespace = (n) => libExports.isObjectExpression(n) && (!n.properties.length || n.properties.some((p) => libExports.isObjectProperty(p) && libExports.isIdentifier(p.value)));
function inlineNamespaceAlias(ast, globals, holds = () => false) {
  const applied = [], rejected = [], checks = [];
  const names = /* @__PURE__ */ new Set();
  const targets = /* @__PURE__ */ new Set();
  const aliasedBy = /* @__PURE__ */ new Map();
  walk$1(ast, (n) => {
    if (libExports.isAssignmentExpression(n) && libExports.isMemberExpression(n.left) && libExports.isIdentifier(n.right)) targets.add(n.right.name);
    const obj = libExports.isVariableDeclarator(n) ? n.init : libExports.isAssignmentExpression(n) ? n.right : null;
    const id2 = libExports.isVariableDeclarator(n) ? n.id : libExports.isAssignmentExpression(n, { operator: "=" }) ? n.left : null;
    if (!libExports.isIdentifier(id2)) return;
    if (namespace(obj)) {
      names.add(id2.name);
      for (const prop of obj.properties) if (libExports.isObjectProperty(prop) && libExports.isIdentifier(prop.value)) targets.add(prop.value.name);
    } else if (libExports.isIdentifier(obj)) {
      if (!aliasedBy.has(obj.name)) aliasedBy.set(obj.name, /* @__PURE__ */ new Set());
      aliasedBy.get(obj.name).add(id2.name);
    }
  });
  if (!names.size || !targets.size) return { applied, rejected, checks };
  for (const source of names) for (const id2 of aliasedBy.get(source) ?? []) names.add(id2);
  const candidates = [];
  const aliases = [];
  const { refs, unsafeReceivers, orderOf, initialized, risk, ready } = nameStability(ast, globals, names, targets, ({ path, scope, afterRotation, ...m }, value) => {
    if (libExports.isIdentifier(value) && names.has(value.name)) aliases.push({ ...m, sourceRef: value, sourceSymbol: identity(scope, value.name) });
    else if (namespace(value)) candidates.push({ ...m, path, scope, afterRotation, value });
  });
  const bySource = /* @__PURE__ */ new Map();
  for (const a of aliases) {
    const list = bySource.get(a.sourceSymbol) ?? [];
    list.push(a);
    bySource.set(a.sourceSymbol, list);
  }
  for (const c of candidates) {
    let add = function(key, v, i) {
      if (key === null || key === "__proto__" || values.has(key)) return false;
      values.set(key, v);
      if (libExports.isIdentifier(v)) props.set(key, { target: v, at: i });
      return true;
    };
    const group = [c];
    const parentOf = /* @__PURE__ */ new Map();
    const aliasRefs = /* @__PURE__ */ new Set();
    const seenSymbols = /* @__PURE__ */ new Set([c.symbol]);
    let groupBad = false;
    for (let i = 0; i < group.length && !groupBad; i++) {
      for (const a of bySource.get(group[i].symbol) ?? []) {
        if (seenSymbols.has(a.symbol)) {
          groupBad = true;
          break;
        }
        seenSymbols.add(a.symbol);
        parentOf.set(a, group[i]);
        aliasRefs.add(a.sourceRef);
        group.push(a);
      }
    }
    const uses = refs.get(c.symbol) ?? [];
    if (!uses.length && group.length === 1) continue;
    const order = orderOf(c.body);
    const at2 = order.index.get(c.init);
    if (at2 === void 0) continue;
    const { id: id2, value, init } = c;
    const rejectedSeen = /* @__PURE__ */ new Map();
    const reject = (who, reason, code = "namespace-alias") => {
      let seen = rejectedSeen.get(who);
      if (!seen) rejectedSeen.set(who, seen = /* @__PURE__ */ new Set());
      if (seen.has(reason)) return;
      seen.add(reason);
      rejected.push({
        object: who.id.name,
        objectRange: { start: who.init.start ?? null, end: who.init.end ?? null },
        line: who.id.loc?.start.line ?? 0,
        column: who.id.loc?.start.column ?? -1,
        code,
        message: "别名保留：" + reason
      });
    };
    if (groupBad) {
      reject(c, "别名链有循环或重复目标");
      continue;
    }
    const props = /* @__PURE__ */ new Map();
    const values = /* @__PURE__ */ new Map();
    const setup = /* @__PURE__ */ new Set();
    let invalid = !value.properties.every((p) => {
      if (libExports.isSpreadElement(p) || p.computed || libExports.isObjectMethod(p) && p.kind !== "method") return false;
      const key = libExports.isIdentifier(p.key) ? p.key.name : libExports.isStringLiteral(p.key) || libExports.isNumericLiteral(p.key) ? String(p.key.value) : null;
      return add(key, libExports.isObjectMethod(p) ? p : p.value, at2);
    });
    if (empty(value)) {
      for (let i = at2 + 1; i < order.items.length; i++) {
        const a = order.items[i];
        if (!libExports.isAssignmentExpression(a, { operator: "=" }) || !libExports.isMemberExpression(a.left) || !libExports.isIdentifier(a.left.object, { name: id2.name })) break;
        if (!add(keyOf$2(a.left), a.right, i)) {
          invalid = true;
          break;
        }
        setup.add(a.left);
      }
    }
    if (invalid) {
      reject(c, "对象包含动态、重复或非普通属性", "non-plain-literal");
      continue;
    }
    if (!props.size) continue;
    let groupDoubt;
    for (const who of group) {
      const why = risk(who.symbol, who);
      if (why && !why.open) {
        reject(who, why.reason);
        groupBad = true;
        break;
      }
      groupDoubt ??= why?.reason ?? (who.inner ? who.id.name + " 的赋值写在函数里，看不出什么时候执行" : void 0);
      if (who !== c) {
        if (who.body !== c.body) {
          reject(who, "别名和对象不在同一段执行列表里");
          groupBad = true;
          break;
        }
        const parent = parentOf.get(who);
        const selfAt = order.index.get(who.init), parentAt = parent ? order.index.get(parent.init) : void 0;
        if (selfAt === void 0 || parentAt === void 0 || selfAt <= parentAt) {
          reject(who, "别名赋值可能在对象初始化之前执行");
          groupBad = true;
          break;
        }
      }
    }
    if (groupBad) continue;
    const found = [];
    const groupChecks = [];
    for (const memberCand of group) {
      if (invalid) break;
      const ownUses = refs.get(memberCand.symbol) ?? [];
      const ownAt = order.index.get(memberCand.init);
      for (const r of ownUses) {
        if (aliasRefs.has(r.node)) continue;
        const m = r.parentPath;
        if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== r.node) {
          reject(memberCand, "对象本身被传出或参与运算", "escapes");
          invalid = true;
          break;
        }
        if (m.isMemberExpression() && setup.has(m.node)) continue;
        const key = keyOf$2(m.node);
        if (key === null || isWriteContext(m)) {
          reject(memberCand, key === null ? "对象使用动态键" : "属性 " + key + " 被写入或删除", "written");
          invalid = true;
          break;
        }
        const prop = props.get(key);
        const up = m.parentPath;
        const receiver = (up.isCallExpression() || up.isOptionalCallExpression()) && up.node.callee === m.node || up.isTaggedTemplateExpression() && up.node.tag === m.node;
        if (receiver) {
          const v = values.get(key);
          if (!v) {
            reject(memberCand, "调用继承方法可能传出或改写对象", "escapes");
            invalid = true;
            break;
          }
          const fn = functionOf(v, c.scope);
          if (fn && unsafeReceivers.has(fn)) {
            reject(memberCand, key + " 可能通过 this 改写或传出对象", "function-uses-this");
            invalid = true;
            break;
          }
          reject(memberCand, key + " 作为方法调用，保留 this");
          continue;
        }
        if (!prop) continue;
        const name = prop.target.name, source = identity(c.scope, name);
        const checkable = global(memberCand.symbol) && global(source) && ast.program.sourceType === "script";
        const when = m.isMemberExpression() && (ready(m, order, Math.max(prop.at, ownAt), memberCand === c && c.afterRotation ? at2 - 1 : -1) || !!c.inner && checkable && elsewhere(m, c.path) && "读取它的函数可能在赋值之前就被调用");
        if (!when) {
          reject(memberCand, key + " 是可选访问或可能在初始化前读取");
          continue;
        }
        if (source === c.symbol || source === memberCand.symbol || !libExports.isValidIdentifier(name) || name === "arguments" || identity(m.scope, name) !== source) {
          reject(memberCand, name + " 无法解析到相同绑定");
          continue;
        }
        const why = risk(source);
        if (why && !why.open) {
          reject(memberCand, why.reason);
          continue;
        }
        if (!initialized(source, c, prop.at)) {
          reject(memberCand, name + " 的 var 初值可能尚未执行");
          continue;
        }
        const doubt = groupDoubt ?? why?.reason ?? (typeof when === "string" ? when : void 0);
        let check;
        if (doubt) {
          if (!checkable) {
            reject(memberCand, doubt);
            continue;
          }
          check = groupChecks.find((x) => x.object === memberCand.id && x.key === key);
          if (!check) groupChecks.push(check = { object: memberCand.id, key, target: prop.target });
        }
        found.push({ memberCand, path: m, target: name, check, doubt });
      }
    }
    if (invalid) continue;
    checks.push(...groupChecks);
    const held = new Set(groupChecks.filter((x) => holds(x)));
    const pending = found.filter(({ memberCand, target, check, doubt }) => {
      if (!check || held.has(check)) return true;
      reject(memberCand, doubt + "，还没有在页面里核对到 " + memberCand.id.name + "." + check.key + " 就是 " + target);
      return false;
    });
    if (!pending.length) continue;
    const readsBy = /* @__PURE__ */ new Map();
    for (const { memberCand, path, target, check } of pending) {
      const member = path.node;
      const node = libExports.inherits(libExports.identifier(target), member);
      path.replaceWith(node);
      const list = readsBy.get(memberCand) ?? [];
      list.push({ member, node, ...check ? { check } : {} });
      readsBy.set(memberCand, list);
    }
    for (const [memberCand, reads] of readsBy) {
      applied.push({
        id: memberCand.id,
        init: memberCand.init,
        global: global(memberCand.symbol) || reads.some((r) => global(identity(c.scope, r.node.name))),
        reads
      });
    }
  }
  return { applied, rejected, checks };
}
const ENCODERS = /* @__PURE__ */ new Set(["Utf8", "Latin1", "Utf16", "Utf16LE", "Hex", "Base64", "Base64url"]);
const CIPHERS = /* @__PURE__ */ new Set(["AES", "DES", "TripleDES", "RC4", "RC4Drop", "Rabbit", "RabbitLegacy", "Blowfish", "SM4", "sm4"]);
const DIGEST = /^(?:Hmac)?(?:MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160|SM3)$/;
const isMember = (n) => libExports.isMemberExpression(n);
function calleeTail(callee) {
  if (libExports.isIdentifier(callee)) return [null, callee.name];
  return isMember(callee) ? [isMember(callee.object) ? keyOf$2(callee.object) : libExports.isIdentifier(callee.object) ? callee.object.name : null, keyOf$2(callee)] : [null, null];
}
function encoded(n) {
  if (!libExports.isCallExpression(n) || n.arguments.length !== 1 || !isMember(n.callee) || keyOf$2(n.callee) !== "parse" || !isMember(n.callee.object)) return null;
  const enc = keyOf$2(n.callee.object), holder = n.callee.object.object;
  if (!enc || !ENCODERS.has(enc) || !isMember(holder) || keyOf$2(holder) !== "enc") return null;
  const ns = holder.object;
  const root = libExports.isCallExpression(ns) && !ns.arguments.length ? ns.callee : isMember(ns) && ["a", "default"].includes(keyOf$2(ns) ?? "") ? ns.object : ns;
  return libExports.isIdentifier(root) ? { root, plain: root === ns, enc, arg: n.arguments[0] } : null;
}
function materialArg(call, i) {
  const [holder, fn] = calleeTail(call.callee);
  if (!fn) return false;
  if (fn === "parse") return i === 0 && ENCODERS.has(holder ?? "");
  if (fn === "encrypt" || fn === "decrypt") return i === 1 && CIPHERS.has(holder ?? "");
  if (fn === "PBKDF2" || fn === "EvpKDF") return i < 2;
  if (fn === "setPublicKey" || fn === "setPrivateKey") return i === 0;
  if (fn === "doEncrypt" || fn === "doDecrypt" || fn === "doSignature") return i === 1;
  return i === 1 && fn.startsWith("Hmac") && DIGEST.test(fn);
}
const propName = (p) => !p.computed && libExports.isIdentifier(p.key) ? p.key.name : libExports.isStringLiteral(p.key) ? p.key.value : null;
const worst = (a, b) => a === "write" || b === "write" ? "write" : a === "unknown" || b === "unknown" ? "unknown" : "read";
function useOf(p, seen, depth = 0) {
  const up = p.parentPath, n = p.node;
  if (!up || depth > 12) return "unknown";
  const flow = () => useOf(up, seen, depth + 1);
  const into = (b) => {
    if (!b) return "unknown";
    if (seen.has(b)) return "read";
    seen.add(b);
    return b.referencePaths.reduce((r, x) => r === "write" ? r : worst(r, useOf(x, seen, depth + 1)), "read");
  };
  if (up.isMemberExpression() || up.isOptionalMemberExpression()) {
    if (up.node.object !== n) return "read";
    if (isWriteContext(up)) return "write";
    const call = up.parentPath;
    if ((call?.isCallExpression() || call?.isOptionalCallExpression()) && call.node.callee === up.node) return ["toString", "clone", "slice", "join"].includes(keyOf$2(up.node) ?? "") ? "read" : ["concat", "clamp", "push", "splice", "fill", "sort", "reverse"].includes(keyOf$2(up.node) ?? "") ? "write" : "unknown";
    return flow();
  }
  if (up.isBinaryExpression() && /^[!=]==?$|^instanceof$/.test(up.node.operator)) return "write";
  if (up.isExpressionStatement() || up.isBinaryExpression() || up.isTemplateLiteral() || up.isUnaryExpression() && up.node.operator !== "delete") return "read";
  if ((up.isIfStatement() || up.isWhileStatement() || up.isConditionalExpression()) && up.node.test === n) return "read";
  if (up.isSequenceExpression()) return up.node.expressions.at(-1) === n ? flow() : "read";
  if (up.isLogicalExpression() || up.isConditionalExpression() || up.isObjectExpression() || up.isArrayExpression()) return flow();
  if (up.isObjectProperty()) return up.node.value === n && up.parentPath.isObjectExpression() ? useOf(up.parentPath, seen, depth + 1) : "unknown";
  if (up.isVariableDeclarator()) return libExports.isIdentifier(up.node.id) ? into(up.scope.getBinding(up.node.id.name)) : "unknown";
  if (up.isAssignmentExpression({ operator: "=" }) && up.node.right === n) return libExports.isIdentifier(up.node.left) ? worst(into(up.scope.getBinding(up.node.left.name)), flow()) : "unknown";
  if (up.isCallExpression() && up.node.callee !== n) {
    const i = up.node.arguments.indexOf(n), [holder, fn] = calleeTail(up.node.callee);
    if (fn && ((fn === "encrypt" || fn === "decrypt") && CIPHERS.has(holder ?? "") || holder && (DIGEST.test(fn) || fn === "PBKDF2" || fn === "EvpKDF") || fn === "stringify" && (holder === "JSON" || ENCODERS.has(holder ?? "")) || !holder && fn === "String" && !up.scope.getBinding(fn))) return "read";
    if (holder === "console") return "read";
    const b = libExports.isIdentifier(up.node.callee) ? up.scope.getBinding(up.node.callee.name) : void 0;
    const f = !b?.constant ? null : b.path.isFunctionDeclaration() ? b.path : b.path.isVariableDeclarator() ? b.path.get("init") : null;
    if (!f?.isFunction() || up.node.arguments.slice(0, i + 1).some((a) => libExports.isSpreadElement(a))) return "unknown";
    const param = f.node.params[i];
    let usesArguments2 = false;
    libExports.traverseFast(f.node, (x) => {
      if (libExports.isIdentifier(x, { name: "arguments" })) usesArguments2 = true;
    });
    if (usesArguments2 || f.node.params.slice(0, i + 1).some((x) => libExports.isRestElement(x))) return "unknown";
    return !param ? "read" : libExports.isIdentifier(param) ? into(f.scope.getBinding(param.name)) : "unknown";
  }
  return "unknown";
}
function inlineFixedMaterial(ast, globals, holds = () => false) {
  const applied = [], held = [], checks = [];
  const done = { applied, held, checks };
  const objects = /* @__PURE__ */ new Set(), texts = /* @__PURE__ */ new Set(), slots = /* @__PURE__ */ new Set(), roots = /* @__PURE__ */ new Set();
  let patched = false;
  walk$1(ast, (n) => {
    if (libExports.isCallExpression(n)) n.arguments.forEach((a, i) => {
      if (libExports.isIdentifier(a) && materialArg(n, i)) slots.add(a.name);
    });
    else if (libExports.isObjectProperty(n)) {
      if (libExports.isIdentifier(n.value) && propName(n) === "iv") slots.add(n.value.name);
    }
    const id2 = libExports.isVariableDeclarator(n) ? n.id : libExports.isAssignmentExpression(n, { operator: "=" }) ? n.left : null;
    const value = libExports.isVariableDeclarator(n) ? n.init : libExports.isAssignmentExpression(n) ? n.right : null;
    if (isMember(id2) && keyOf$2(id2) === "parse" && isMember(id2.object) && ENCODERS.has(keyOf$2(id2.object) ?? "")) patched = true;
    if (!libExports.isIdentifier(id2)) return;
    const e = encoded(value);
    if (e) {
      objects.add(id2.name);
      roots.add(e.root.name);
    } else if (libExports.isStringLiteral(value) && value.value) texts.add(id2.name);
  });
  const names = /* @__PURE__ */ new Set([...objects, ...[...texts].filter((x) => slots.has(x))]);
  if (!names.size) return done;
  const found = [];
  const st = nameStability(ast, globals, names, roots, (m) => {
    if (!m.inner) found.push(m);
  });
  const valueOf = (m) => libExports.isVariableDeclarator(m.init) ? m.init.init : m.init.right;
  for (const wantText of [true, false]) for (const m of found) {
    const value = valueOf(m), e = wantText ? null : encoded(value);
    const text = wantText ? value : e?.arg;
    if (!libExports.isStringLiteral(text)) continue;
    const order = st.orderOf(m.body), at2 = order.index.get(m.init);
    const reads = (st.refs.get(m.symbol) ?? []).filter((r) => {
      const up = r.parentPath;
      if (e) return !up?.isUnaryExpression() && (global(m.symbol) || r.getFunctionParent()?.node !== m.path.getFunctionParent()?.node);
      return up?.isCallExpression() ? materialArg(up.node, up.node.arguments.indexOf(r.node)) : !!up?.isObjectProperty() && up.node.value === r.node && propName(up.node) === "iv";
    });
    if (at2 === void 0 || !reads.length) continue;
    const name = m.id.name, hold = (why2) => {
      held.push({ id: m.id, why: why2 });
    };
    const why = st.rewritten(m.symbol, m), out = st.outside(m.symbol, name);
    if (why || out && !out.open) {
      hold(why ?? out.reason);
      continue;
    }
    let doubt = out?.reason;
    const rootSymbol = e ? identity(m.scope, e.root.name) : null;
    if (e && rootSymbol) {
      if (patched || st.rewritten(rootSymbol) || st.setOnHost(rootSymbol) || !e.plain && (typeof rootSymbol === "string" || !rootSymbol.constant)) {
        hold(e.root.name + " 的编码方法可能被换掉");
        continue;
      }
      const seen = /* @__PURE__ */ new Set();
      const use = (st.refs.get(m.symbol) ?? []).reduce((r, x) => worst(r, useOf(x, seen)), "read");
      if (use === "write") {
        hold(name + " 的内容被改写，或者拿它比较是不是同一个对象");
        continue;
      }
      if (use === "unknown") {
        if (!slots.has(name)) {
          hold(name + " 交给了内容看不清的代码，可能被改写");
          continue;
        }
        doubt ??= name + " 交给了内容看不清的代码，可能被改写";
      }
    }
    const ok = reads.filter((r) => {
      if (rootSymbol && identity(r.scope, e.root.name) !== rootSymbol) return false;
      const when = st.ready(r, order, at2, m.afterRotation ? at2 - 1 : -1);
      if (typeof when === "string") doubt ??= when;
      return !!when;
    });
    if (!ok.length) {
      hold(name + " 可能在赋值前读取");
      continue;
    }
    if (doubt) {
      if (!global(m.symbol) || ast.program.sourceType !== "script") {
        hold(doubt);
        continue;
      }
      const check = { id: m.id, enc: e?.enc ?? null, text: text.value };
      checks.push(check);
      if (!holds(check)) {
        hold(doubt + "，还没有在页面里核对到它此刻的值");
        continue;
      }
    }
    const list = [];
    for (const r of ok) {
      const node = r.node, up = r.parentPath;
      const literal = libExports.cloneNode(value, true, true);
      literal.leadingComments = literal.innerComments = literal.trailingComments = null;
      if (up?.isObjectProperty() && up.node.shorthand) up.node.shorthand = false;
      r.replaceWith(libExports.inherits(literal, node));
      list.push({ node, value: literal });
    }
    applied.push({ id: m.id, init: m.init, global: global(m.symbol), checked: !!doubt, reads: list });
  }
  return done;
}
function bytesOf(enc, text) {
  try {
    if (enc === "Utf8") {
      encodeURIComponent(text);
      return [...new TextEncoder().encode(text)];
    }
    if (enc === "Latin1") return [...text].map((c) => c.charCodeAt(0) & 255);
    if (enc === "Hex") return /^(?:[0-9a-f]{2})*$/i.test(text) ? (text.match(/../g) ?? []).map((h) => parseInt(h, 16)) : null;
    if (enc === "Base64") return /^[A-Za-z0-9+/]*={0,2}$/.test(text) && text.length % 4 === 0 ? [...atob(text)].map((c) => c.charCodeAt(0)) : null;
  } catch {
  }
  return null;
}
function materialPair(c, name) {
  const label = name + " 的值";
  if (!c.enc) return { left: name, right: JSON.stringify(c.text), label };
  const b = bytesOf(c.enc, c.text);
  if (!b || b.length > 512) return null;
  const words = [];
  b.forEach((x, i) => {
    words[i >>> 2] = (words[i >>> 2] ?? 0) | x << 24 - i % 4 * 8;
  });
  return { left: "(" + [name + ".sigBytes===" + b.length, ...words.map((w, i) => name + ".words[" + i + "]===" + w)].join("&&") + ")", right: "true", label };
}
function attached$2(p) {
  const c = p.container;
  return !!c && (Array.isArray(c) ? c[p.key] === p.node : c[p.key] === p.node);
}
function valueNode(v, scope) {
  if (typeof v === "string") return libExports.stringLiteral(v);
  if (typeof v === "boolean") return libExports.booleanLiteral(v);
  if (v === null) return libExports.nullLiteral();
  if (v === void 0) return scope.getBinding("undefined") ? libExports.unaryExpression("void", libExports.numericLiteral(0)) : libExports.identifier("undefined");
  if (Number.isNaN(v) || !Number.isFinite(v)) {
    const name = Number.isNaN(v) ? "NaN" : "Infinity";
    if (scope.getBinding(name)) return null;
    const id2 = libExports.identifier(name);
    return v === -Infinity ? libExports.unaryExpression("-", id2) : id2;
  }
  if (v < 0 || Object.is(v, -0)) return libExports.unaryExpression("-", libExports.numericLiteral(-v));
  return libExports.numericLiteral(v);
}
function hasCandidate$2(ast) {
  return someNode(ast.program, (n) => n.type === "CallExpression" && (libExports.isFunctionExpression(n.callee) || libExports.isArrowFunctionExpression(n.callee)) && n.arguments.some((a) => libExports.isArrayExpression(a) && a.elements.some(itemMayYield)));
}
function inlineArrayConstants(ast) {
  if (!hasCandidate$2(ast) || reflectiveIn(ast.program)) return [];
  freshScopes(ast);
  let program = null;
  traverse$3(ast, { Program(p) {
    program = p;
    p.stop();
  } });
  if (!program) return [];
  const reads = arrayTableReads(program, true);
  if (reads.size === 0) return [];
  const out = [];
  for (const r of reads.values()) {
    const m = r.path;
    if (!m.node || !attached$2(m)) continue;
    const parent = m.parentPath;
    const called = !!parent && ((parent.isCallExpression() || parent.isOptionalCallExpression() || parent.isNewExpression()) && parent.node.callee === m.node || parent.isTaggedTemplateExpression() && parent.node.tag === m.node);
    let next;
    if (r.element.kind === "literal") {
      if (called) continue;
      next = valueNode(r.element.value, m.scope);
    } else {
      next = m.scope.getBinding(r.element.name) ? null : libExports.identifier(r.element.name);
    }
    if (!next) continue;
    const range2 = { start: typeof m.node.start === "number" ? m.node.start : null, end: typeof m.node.end === "number" ? m.node.end : null };
    const original = generate(m.node, { compact: true }).code;
    m.replaceWith(next);
    out.push({ table: r.table, index: r.index, range: range2, original, replaced: generate(next, { compact: true }).code, arrayStart: r.arrayStart });
  }
  return out;
}
function readsAfterDeclaration(b) {
  const declFn = b.scope.getFunctionParent();
  const declEnd = b.path.parentPath?.node?.end ?? b.path.node.end;
  const declStmt = b.path.parentPath?.isVariableDeclaration() ? b.path.parentPath : null;
  const afterDecl = (p) => {
    if (!declStmt || typeof declStmt.listKey !== "string") return false;
    const later = p.findParent((x) => x.parentPath === declStmt && x.listKey === "declarations");
    if (later && typeof later.key === "number" && later.key > b.path.key) return true;
    const holder = p.findParent((x) => x.parentPath === declStmt.parentPath && x.listKey === declStmt.listKey);
    return !!holder && typeof holder.key === "number" && holder.key > declStmt.key;
  };
  const out = [];
  for (const r of b.referencePaths) {
    const rn = r.node;
    if (r.parentPath?.isUnaryExpression({ operator: "typeof" }) || typeof rn.start !== "number") continue;
    const fn = r.getFunctionParent();
    let safe = false;
    if (fn && fn.scope !== declFn) {
      let top = fn;
      while (top.getFunctionParent() && top.getFunctionParent().scope !== declFn) top = top.getFunctionParent();
      safe = !top.isFunctionDeclaration() && afterDecl(top);
    } else safe = afterDecl(r) && !r.findParent((x) => x.isLoop() && x.node.start < declEnd);
    if (safe) out.push(r);
  }
  return out;
}
function attached$1(p) {
  const c = p.container;
  return !!c && (Array.isArray(c) ? c[p.key] === p.node : c[p.key] === p.node);
}
const isValueLiteral = (n) => libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n);
function inlineDecodedLocals(ast, isDecoded) {
  freshScopes(ast);
  const out = [];
  const decls = [];
  const decoded = (n) => n.type === "VariableDeclarator" && libExports.isIdentifier(n.id) && isValueLiteral(n.init) && isDecoded(n.init);
  traverseWhere(ast, decoded, { VariableDeclarator(p) {
    if (decoded(p.node)) decls.push(p);
  } });
  for (const p of decls) {
    const id2 = p.node.id;
    const init = p.node.init;
    const b = p.scope.getBinding(id2.name);
    if (!b || b.path !== p || !b.constant || !["var", "let", "const"].includes(b.kind) || b.scope.path.isProgram()) continue;
    if (evalMayWrite(b.scope.block, id2.name)) continue;
    for (const r of readsAfterDeclaration(b)) {
      if (!libExports.isIdentifier(r.node, { name: id2.name }) || !attached$1(r)) continue;
      const parent = r.parentPath;
      if (parent?.isUnaryExpression({ operator: "delete" })) continue;
      if (parent?.isExportSpecifier()) continue;
      const range2 = { start: typeof r.node.start === "number" ? r.node.start : null, end: typeof r.node.end === "number" ? r.node.end : null };
      if (parent?.isObjectProperty() && parent.node.shorthand && parent.node.value === r.node) parent.node.shorthand = false;
      const lit = libExports.cloneNode(init, false, true);
      lit.start = null;
      lit.end = null;
      lit.loc = null;
      r.replaceWith(lit);
      out.push({ name: id2.name, range: range2, declStart: typeof id2.start === "number" ? id2.start : null, replaced: generate(lit, { compact: true }).code });
    }
  }
  return out;
}
class Bail extends Error {
}
const bail = () => {
  throw new Bail();
};
const isFn = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const prim = (v) => typeof v === "object" && v !== null ? bail() : v;
const truthy = (v) => typeof v === "object" && v !== null ? true : !!v;
class Env {
  constructor(outer, args) {
    this.outer = outer;
    this.args = args;
  }
  vars = /* @__PURE__ */ new Map();
  find(b) {
    return this.vars.has(b) ? this : this.outer?.find(b) ?? null;
  }
  get(b) {
    return this.vars.get(b);
  }
  set(b, v) {
    this.vars.set(b, v);
  }
  /** 箭头函数没有自己的 arguments，用外面的 */
  argsOf() {
    return this.args ?? this.outer?.argsOf() ?? null;
  }
}
const STRING_METHODS = /* @__PURE__ */ new Set(["charAt", "charCodeAt", "codePointAt", "indexOf", "lastIndexOf", "slice", "substring", "substr", "split", "concat", "toLowerCase", "toUpperCase", "trim"]);
const ARRAY_READS = /* @__PURE__ */ new Set(["join", "slice", "concat", "indexOf", "map"]);
const ARRAY_WRITES = /* @__PURE__ */ new Set(["push", "pop", "shift", "unshift", "reverse"]);
const BUILTINS = /* @__PURE__ */ new Set(["String", "Array", "Number", "parseInt", "undefined", "arguments"]);
const MAX_STEPS = 2e5;
function readsOnly(ref) {
  const m = ref.parent, p = ref.parentPath?.parent;
  if (!libExports.isMemberExpression(m) || m.object !== ref.node || !p) return false;
  if ((libExports.isCallExpression(p) || libExports.isNewExpression(p) || libExports.isOptionalCallExpression(p)) && p.callee === m) {
    const k = memberName(m);
    return k !== null && k !== "map" && libExports.isCallExpression(p) && ARRAY_READS.has(k);
  }
  return !writesMember(ref.parentPath);
}
function writesMember(m) {
  const p = m.parent;
  return libExports.isTaggedTemplateExpression(p) || libExports.isUpdateExpression(p) || libExports.isUnaryExpression(p, { operator: "delete" }) || libExports.isPattern(p) || libExports.isRestElement(p) || (libExports.isAssignmentExpression(p) || libExports.isForXStatement(p)) && p.left === m.node || libExports.isObjectProperty(p) && libExports.isObjectPattern(m.parentPath?.parent);
}
const within$1 = (b, p) => b.scope.path.node === p.node || !!b.scope.path.findParent((x) => x.node === p.node);
function provenPure(root, inner, outside) {
  const own = inner ?? root;
  if (libExports.isArrowFunctionExpression(own.node) && usesArguments(own)) return false;
  const fine = (p) => {
    const n = p.node;
    if (libExports.isThisExpression(n) || libExports.isSuper(n) || libExports.isAwaitExpression(n) || libExports.isYieldExpression(n) || libExports.isNewExpression(n) || libExports.isTaggedTemplateExpression(n) || libExports.isClass(n) || libExports.isWithStatement(n) || libExports.isTryStatement(n) || libExports.isThrowStatement(n) || libExports.isForInStatement(n) || libExports.isImport(n) || libExports.isMetaProperty(n) || libExports.isDebuggerStatement(n)) return false;
    if (libExports.isFunction(n)) {
      if (n.async || n.generator || libExports.isObjectMethod(n)) return false;
      if (p.node !== root.node && libExports.isLoop(p.findParent((x) => x.node === root.node || libExports.isLoop(x.node))?.node)) return false;
    }
    const target = libExports.isAssignmentExpression(n) ? n.left : libExports.isUpdateExpression(n) ? n.argument : null;
    if (libExports.isUnaryExpression(n, { operator: "delete" })) return false;
    if (target) {
      const base = libExports.isMemberExpression(target) ? target.object : target;
      const b2 = libExports.isIdentifier(base) ? p.scope.getBinding(base.name) : void 0;
      if (!b2 || !within$1(b2, own)) return false;
      if (b2.kind === "param" && usesArguments(own)) return false;
    }
    if (!p.isReferencedIdentifier()) return true;
    const name = n.name, b = p.scope.getBinding(name);
    if (!b) return BUILTINS.has(name);
    if (!within$1(b, root)) {
      outside.add(b);
      return true;
    }
    if (!inner || within$1(b, inner)) return true;
    const d = b.path.node;
    return readsOnly(p) || libExports.isCallExpression(p.parent) && p.parent.callee === n || libExports.isVariableDeclarator(d) && (libExports.isStringLiteral(d.init) || libExports.isNumericLiteral(d.init));
  };
  let ok = fine(root);
  if (ok) root.traverse({ enter(p) {
    if (!fine(p)) {
      ok = false;
      p.stop();
    }
  } });
  return ok;
}
class Machine {
  constructor(outside) {
    this.outside = outside;
  }
  /** 查过写死的表，或者用过 String.fromCharCode */
  tableUsed = false;
  steps = 0;
  /** 调用时传进来的：从这里面取一项不算查表 */
  given = /* @__PURE__ */ new Set();
  /** 正在执行的函数 */
  active = /* @__PURE__ */ new Set();
  run(c, args) {
    const first = !this.active.has(c.fn.node);
    this.active.add(c.fn.node);
    const v = this.body(c, args);
    if (first) this.active.delete(c.fn.node);
    return v;
  }
  body(c, args) {
    const env = new Env(c.env, libExports.isArrowFunctionExpression(c.fn.node) ? null : args);
    for (const a of [args, ...args]) this.given.add(a);
    subs(c.fn, "params").forEach((p, i) => {
      const n = p.node;
      if (libExports.isIdentifier(n)) env.set(this.bindingOf(p), args[i]);
      else if (libExports.isRestElement(n) && libExports.isIdentifier(n.argument)) {
        const rest = args.slice(i);
        this.given.add(rest);
        env.set(this.bindingOf(sub(p, "argument")), rest);
      } else if (libExports.isAssignmentPattern(n) && libExports.isIdentifier(n.left)) env.set(this.bindingOf(sub(p, "left")), args[i] === void 0 ? this.eval(sub(p, "right"), env) : args[i]);
      else bail();
    });
    const body = sub(c.fn, "body");
    if (!libExports.isBlockStatement(body.node)) return this.eval(body, env);
    const r = this.exec(body, env);
    return r && typeof r === "object" ? r.ret : void 0;
  }
  bindingOf(p) {
    return p.scope.getBinding(p.node.name) ?? bail();
  }
  tick() {
    if (++this.steps > MAX_STEPS) bail();
  }
  exec(p, env) {
    this.tick();
    const n = p.node;
    switch (n.type) {
      case "BlockStatement":
        for (const s of subs(p, "body")) {
          const r = this.exec(s, env);
          if (r) return r;
        }
        return null;
      case "ExpressionStatement":
        this.eval(sub(p, "expression"), env);
        return null;
      case "VariableDeclaration":
        for (const d of subs(p, "declarations")) {
          const { id: id2, init } = d.node;
          if (!libExports.isIdentifier(id2)) bail();
          if (init) env.set(this.bindingOf(sub(d, "id")), this.eval(sub(d, "init"), env));
          else if (n.kind !== "var") env.set(this.bindingOf(sub(d, "id")), void 0);
        }
        return null;
      case "ReturnStatement":
        return { ret: n.argument ? this.eval(sub(p, "argument"), env) : void 0 };
      case "IfStatement":
        if (truthy(this.eval(sub(p, "test"), env))) return this.exec(sub(p, "consequent"), env);
        return n.alternate ? this.exec(sub(p, "alternate"), env) : null;
      case "ForOfStatement":
        return this.forOf(p, n, env);
      case "ForStatement":
      case "WhileStatement":
      case "DoWhileStatement":
        return this.loop(p, n, env);
      case "BreakStatement":
        return n.label ? bail() : "break";
      case "ContinueStatement":
        return n.label ? bail() : "continue";
      case "FunctionDeclaration":
      case "EmptyStatement":
        return null;
      default:
        return bail();
    }
  }
  forOf(p, n, env) {
    const list = this.eval(sub(p, "right"), env);
    if (n.await || !libExports.isVariableDeclaration(n.left) || !libExports.isIdentifier(n.left.declarations[0].id) || !(Array.isArray(list) || typeof list === "string")) return bail();
    const id2 = sub(subs(sub(p, "left"), "declarations")[0], "id");
    for (const x of list) {
      this.tick();
      env.set(this.bindingOf(id2), x);
      const r = this.exec(sub(p, "body"), env);
      if (r === "break") break;
      if (r && r !== "continue") return r;
    }
    return null;
  }
  loop(p, n, env) {
    if (libExports.isForStatement(n) && n.init) {
      if (libExports.isVariableDeclaration(n.init)) this.exec(sub(p, "init"), env);
      else this.eval(sub(p, "init"), env);
    }
    for (let first = libExports.isDoWhileStatement(n); ; first = false) {
      this.tick();
      if (!first && n.test && !truthy(this.eval(sub(p, "test"), env))) return null;
      const r = this.exec(sub(p, "body"), env);
      if (r === "break") return null;
      if (r && r !== "continue") return r;
      if (libExports.isForStatement(n) && n.update) this.eval(sub(p, "update"), env);
    }
  }
  read(p, env) {
    const name = p.node.name, b = p.scope.getBinding(name);
    if (!b) return name === "undefined" ? void 0 : name === "arguments" ? env.argsOf() ?? bail() : bail();
    if (this.outside.has(b)) return this.outside.get(b);
    const e = env.find(b);
    if (e) return e.get(b);
    if (b.kind === "hoisted" && libExports.isFunctionDeclaration(b.path.node) && !b.constantViolations.length) return { fn: b.path, env };
    return b.kind === "var" && libExports.isVariableDeclarator(b.path.node) && this.active.has(b.scope.block) ? void 0 : bail();
  }
  assign(target, v, env) {
    const n = target.node;
    if (libExports.isIdentifier(n)) {
      const b = this.bindingOf(target);
      (env.find(b) ?? env).set(b, v);
      return v;
    }
    if (!libExports.isMemberExpression(n) || !n.computed) return bail();
    const o = this.eval(sub(target, "object"), env), k = prim(this.eval(sub(target, "property"), env));
    if (!Array.isArray(o) || typeof k !== "number" || !Number.isInteger(k) || k < 0 || k > o.length) return bail();
    o[k] = v;
    return v;
  }
  eval(p, env) {
    this.tick();
    const n = p.node, at2 = (k) => this.eval(sub(p, k), env);
    switch (n.type) {
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
        return n.value;
      case "NullLiteral":
        return null;
      case "Identifier":
        return this.read(p, env);
      case "ParenthesizedExpression":
        return at2("expression");
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return { fn: p, env };
      case "SequenceExpression": {
        let v;
        for (const x of subs(p, "expressions")) v = this.eval(x, env);
        return v;
      }
      case "ConditionalExpression":
        return truthy(at2("test")) ? at2("consequent") : at2("alternate");
      case "LogicalExpression": {
        const a = at2("left");
        return (n.operator === "&&" ? truthy(a) : n.operator === "||" ? !truthy(a) : a === null || a === void 0) ? at2("right") : a;
      }
      case "ArrayExpression":
        return subs(p, "elements").map((x) => x.node && libExports.isExpression(x.node) ? this.eval(x, env) : bail());
      case "TemplateLiteral": {
        const xs = subs(p, "expressions");
        return n.quasis.map((q, i) => (q.value.cooked ?? bail()) + (xs[i] ? String(prim(this.eval(xs[i], env))) : "")).join("");
      }
      case "UnaryExpression": {
        const v = at2("argument");
        switch (n.operator) {
          case "!":
            return !truthy(v);
          case "-":
            return -prim(v);
          case "+":
            return +prim(v);
          case "~":
            return ~prim(v);
          case "void":
            return void 0;
          default:
            return bail();
        }
      }
      case "BinaryExpression":
        return libExports.isPrivateName(n.left) ? bail() : this.binary(n.operator, prim(at2("left")), prim(at2("right")));
      case "UpdateExpression": {
        const old = Number(prim(at2("argument"))), next = n.operator === "++" ? old + 1 : old - 1;
        this.assign(sub(p, "argument"), next, env);
        return n.prefix ? next : old;
      }
      case "AssignmentExpression": {
        if (n.operator === "=") return this.assign(sub(p, "left"), at2("right"), env);
        if (/^(?:&&|\|\||\?\?)=$/.test(n.operator)) return bail();
        const a = prim(at2("left"));
        return this.assign(sub(p, "left"), this.binary(n.operator.slice(0, -1), a, prim(at2("right"))), env);
      }
      case "MemberExpression":
        return this.member(p, n, env);
      case "CallExpression":
        return this.callExpression(p, n, env);
      default:
        return bail();
    }
  }
  binary(op, a, b) {
    switch (op) {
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
      case "**":
        return a ** b;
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
      case "<":
        return a < b;
      case "<=":
        return a <= b;
      case ">":
        return a > b;
      case ">=":
        return a >= b;
      case "===":
        return a === b;
      case "!==":
        return a !== b;
      // eslint-disable-next-line eqeqeq
      case "==":
        return a == b;
      // eslint-disable-next-line eqeqeq
      case "!=":
        return a != b;
      default:
        return bail();
    }
  }
  member(p, n, env) {
    const o = this.eval(sub(p, "object"), env);
    if (typeof o !== "string" && !Array.isArray(o)) return bail();
    const k = n.computed ? prim(this.eval(sub(p, "property"), env)) : memberName(n);
    if (k === "length") return o.length;
    const i = typeof k === "string" && /^(?:0|[1-9]\d{0,9})$/.test(k) ? Number(k) : k;
    if (typeof i !== "number" || !Number.isInteger(i) || i < 0) return bail();
    if (i >= o.length) return o === env.argsOf() ? void 0 : bail();
    if (!this.given.has(o)) this.tableUsed = true;
    return o[i];
  }
  callExpression(p, n, env) {
    const callee = sub(p, "callee"), c = callee.node;
    const args = () => subs(p, "arguments").flatMap((a) => {
      if (!libExports.isSpreadElement(a.node)) return [this.eval(a, env)];
      const v = this.eval(sub(a, "argument"), env);
      return Array.isArray(v) ? v : bail();
    });
    if (libExports.isIdentifier(c) && !callee.scope.getBinding(c.name)) {
      const v = args().map(prim);
      if (c.name === "parseInt" && v.length && v.length <= 2) return parseInt(String(v[0]), v[1] === void 0 ? void 0 : Number(v[1]));
      if (c.name === "String" && v.length === 1) return String(v[0]);
      if (c.name === "Number" && v.length === 1) return Number(v[0]);
      return bail();
    }
    if (libExports.isMemberExpression(c)) {
      const k = memberName(c), whole = builtinPath(callee);
      if (k === null) return bail();
      if (whole === "String.fromCharCode" || whole === "String.fromCharCode.apply") {
        const v = args(), codes = whole.endsWith("apply") ? v[1] : v;
        if (!Array.isArray(codes)) return bail();
        this.tableUsed = true;
        return String.fromCharCode(...codes.map((x) => Number(prim(x))));
      }
      const via = whole === "Array.from" ? "slice" : k === "call" ? arrayMethod(sub(callee, "object")) : null;
      if (via) {
        const v = args();
        if (!Array.isArray(v[0]) || !ARRAY_READS.has(via) || whole === "Array.from" && v.length !== 1) return bail();
        const r = this.method(v[0], via, v.slice(1));
        if (this.given.has(v[0]) && via === "slice") this.given.add(r);
        return r;
      }
      const o = this.eval(sub(callee, "object"), env);
      return isFn(o) ? bail() : this.method(o, k, args());
    }
    const f = this.eval(callee, env);
    return isFn(f) ? this.run(f, args()) : bail();
  }
  method(o, k, args) {
    if (typeof o === "string") {
      if (!STRING_METHODS.has(k)) return bail();
      if (k === "charAt" || k === "charCodeAt" || k === "codePointAt") {
        const i = args.length ? Number(prim(args[0])) : 0;
        if (!(i >= 0 && i < o.length)) return bail();
        if (!this.given.has(o)) this.tableUsed = true;
      }
      return o[k](...args.map(prim));
    }
    if (Array.isArray(o)) {
      if (k === "map") {
        const f = args[0];
        return isFn(f) && f.fn.node.params.length <= 2 && !usesArguments(f.fn) ? o.map((x, i) => this.run(f, [x, i])) : bail();
      }
      if (k === "join") return o.some((x) => typeof x === "object" && x !== null) ? bail() : o.join(args.length ? String(prim(args[0])) : ",");
      return ARRAY_READS.has(k) || ARRAY_WRITES.has(k) ? o[k](...args) : bail();
    }
    if (typeof o === "number" && k === "toString") return o.toString(args.length ? Number(prim(args[0])) : 10);
    return bail();
  }
}
function builtinPath(p) {
  const n = p.node;
  if (libExports.isIdentifier(n)) return p.scope.getBinding(n.name) ? null : n.name;
  if (!libExports.isMemberExpression(n)) return null;
  const k = memberName(n), o = builtinPath(sub(p, "object"));
  return k && o ? o + "." + k : null;
}
function arrayMethod(p) {
  const n = p.node;
  if (!libExports.isMemberExpression(n)) return null;
  return builtinPath(sub(p, "object")) === "Array.prototype" || libExports.isArrayExpression(n.object) && !n.object.elements.length ? memberName(n) : null;
}
const quiet = (f) => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Bail || e instanceof RangeError) return null;
    throw e;
  }
};
function constant(p) {
  let plain = true;
  libExports.traverseFast(p.node, (n) => {
    if (libExports.isIdentifier(n) || libExports.isFunction(n) || libExports.isThisExpression(n)) plain = plain && libExports.isIdentifier(n);
  });
  return plain ? quiet(() => ({ v: new Machine(/* @__PURE__ */ new Map()).eval(p, new Env(null, null)) })) : null;
}
function constantArgument(p) {
  const n = p.node;
  if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n)) return { v: n.value };
  if (!libExports.isUnaryExpression(n) && !libExports.isBinaryExpression(n) && !libExports.isParenthesizedExpression(n)) return null;
  const c = constant(p);
  return c && (typeof c.v === "string" || typeof c.v === "number" || typeof c.v === "boolean") ? { v: c.v } : null;
}
const flat = (v) => Array.isArray(v) ? v.length > 0 && v.every((x) => typeof x !== "object") : !isFn(v);
const isPlain = (n) => libExports.isFunctionExpression(n) || libExports.isArrowFunctionExpression(n);
function pureDecoderOf(b) {
  const writes = [];
  let expr = null;
  if (b.kind === "hoisted") {
    if (libExports.isFunctionDeclaration(b.path.node) && !b.constantViolations.length && !libExports.isProgram(b.scope.block) && !evalMayWrite(b.scope.block, b.identifier.name)) expr = b.path;
  } else if (b.kind === "param") expr = iifeArgument(b);
  else {
    const w = singleWrite(b);
    if (w) {
      writes.push(w);
      expr = w.value;
    }
  }
  if (!expr) return null;
  expr = strip(expr);
  let root = expr, inner = null;
  if (!libExports.isFunction(expr.node)) {
    if (!libExports.isCallExpression(expr.node)) return null;
    const maker = strip(sub(expr, "callee"));
    if (!isPlain(maker.node) || calledByName(maker)) return null;
    root = maker;
    let ret = sub(maker, "body");
    if (libExports.isBlockStatement(ret.node)) {
      const last = subs(ret, "body").slice(-1)[0];
      ret = last && libExports.isReturnStatement(last.node) && last.node.argument ? sub(last, "argument") : null;
    }
    inner = ret && isPlain(strip(ret).node) ? strip(ret) : null;
    if (!inner) return null;
  }
  const used = /* @__PURE__ */ new Set();
  if (!provenPure(root, inner, used)) return null;
  const outside = /* @__PURE__ */ new Map();
  for (const o of used) {
    if (o === b) return null;
    let from = iifeArgument(o);
    if (!from) {
      const w = singleWrite(o);
      if (!w) return null;
      writes.push(w);
      from = w.value;
    }
    const c = constant(from);
    if (!c || !flat(c.v) || Array.isArray(c.v) && !o.referencePaths.every(readsOnly)) return null;
    outside.set(o, c.v);
  }
  const none = new Env(null, null);
  let made = { fn: root, env: none };
  if (inner) {
    const args = subs(expr, "arguments").map((a) => libExports.isExpression(a.node) ? constant(a) : null);
    if (args.some((a) => !a || !flat(a.v))) return null;
    made = quiet(() => new Machine(outside).run({ fn: root, env: none }, args.map((a) => a.v)));
    if (made === null || !isFn(made) || made.fn.node !== inner.node) return null;
  }
  const fn = made, seen = /* @__PURE__ */ new Map();
  return {
    name: b.identifier.name,
    writes,
    call(args) {
      const key = JSON.stringify(args);
      let r = seen.get(key);
      if (r === void 0) {
        const m = new Machine(outside), v = quiet(() => m.run(fn, args.slice()));
        r = typeof v === "string" && m.tableUsed ? v : null;
        seen.set(key, r);
      }
      return r;
    }
  };
}
const decoderReady = (d, at2, order) => d.writes.every((w) => order.after(w, at2));
const newPureDecodeState = () => ({ scopes: /* @__PURE__ */ new Set() });
const compact$1 = (n) => generate(n, { compact: true, comments: false }).code;
const rangeOf = (n) => ({ start: n.start ?? null, end: n.end ?? null });
const at = (n, from) => {
  n.start = from.start;
  n.end = from.end;
  n.loc = from.loc;
  return n;
};
function argumentOf(p) {
  const n = p.node;
  if (libExports.isAssignmentExpression(n, { operator: "=" }) && libExports.isIdentifier(n.left)) {
    const c = constantArgument(sub(p, "right"));
    return c ? { v: c.v, effect: n } : null;
  }
  return constantArgument(p);
}
const fixed = (a) => libExports.isLiteral(a) || libExports.isUnaryExpression(a) || libExports.isBinaryExpression(a) || libExports.isAssignmentExpression(a) || libExports.isParenthesizedExpression(a);
const fixedCall = (n) => n.type === "CallExpression" && libExports.isIdentifier(n.callee) && n.arguments.length && n.arguments.every(fixed) ? n.callee.name : null;
const bare$1 = (n) => libExports.isParenthesizedExpression(n) ? bare$1(n.expression) : n;
const READS_TEXT = /* @__PURE__ */ new Set(["fromCharCode", "charAt", "charCodeAt", "codePointAt"]);
function mayDecode(fn) {
  const n = bare$1(fn);
  if (!libExports.isFunction(n) || n.async || n.generator) return false;
  let reads = false;
  const impure = someNode(n, (x) => {
    switch (x.type) {
      case "ThisExpression":
      case "Super":
      case "AwaitExpression":
      case "YieldExpression":
      case "NewExpression":
      case "TaggedTemplateExpression":
      case "ClassExpression":
      case "ClassDeclaration":
      case "WithStatement":
      case "TryStatement":
      case "ThrowStatement":
      case "ForInStatement":
      case "Import":
      case "MetaProperty":
      case "DebuggerStatement":
      case "ObjectMethod":
        return true;
      case "UnaryExpression":
        return x.operator === "delete";
      case "MemberExpression":
        if (x.computed || READS_TEXT.has(x.property.name)) reads = true;
        return false;
      default:
        return false;
    }
  });
  return !impure && reads;
}
const mayBeDecoder = (value) => {
  const v = bare$1(value);
  return mayDecode(libExports.isCallExpression(v) ? v.callee : v);
};
function candidateNames(ast) {
  const called = /* @__PURE__ */ new Set(), out = /* @__PURE__ */ new Set();
  walk$1(ast.program, (n) => {
    const name = fixedCall(n);
    if (name) called.add(name);
  });
  if (!called.size) return out;
  const add = (id2, value) => {
    if (libExports.isIdentifier(id2) && called.has(id2.name) && !out.has(id2.name) && value()) out.add(id2.name);
  };
  walk$1(ast.program, (n) => {
    if (n.type === "FunctionDeclaration") add(n.id, () => mayDecode(n));
    else if (n.type === "VariableDeclarator") add(n.id, () => mayBeDecoder(n.init));
    else if (n.type === "AssignmentExpression") add(n.left, () => mayBeDecoder(n.right));
    else if (n.type === "CallExpression") {
      const c = bare$1(n.callee), f = libExports.isFunction(c) ? c : libExports.isMemberExpression(c) ? bare$1(c.object) : null;
      if (libExports.isFunction(f)) f.params.forEach((p, i) => add(p, () => mayBeDecoder(n.arguments[f === c ? i : i + 1])));
    }
  });
  return out;
}
const hasCandidate$1 = (ast) => someNode(ast.program, (n) => fixedCall(n) !== null);
const isCallee = (p) => (libExports.isCallExpression(p.parent) || libExports.isOptionalCallExpression(p.parent) || libExports.isNewExpression(p.parent)) && p.parent.callee === p.node || libExports.isTaggedTemplateExpression(p.parent) && p.parent.tag === p.node;
function decodeCalls(ast, scopes, out) {
  freshScopes(ast);
  const names = candidateNames(ast);
  if (!names.size) return;
  const calls = /* @__PURE__ */ new Map();
  traverseWhere(ast, (n) => n.type === "CallExpression" && libExports.isIdentifier(n.callee) && names.has(n.callee.name), {
    CallExpression(p) {
      const c = p.node.callee;
      if (!libExports.isIdentifier(c) || !p.node.arguments.length || isCallee(p)) return;
      const b = p.scope.getBinding(c.name);
      if (!b || libExports.isProgram(b.scope.block)) return;
      const list = calls.get(b);
      if (list) list.push(p);
      else calls.set(b, [p]);
    }
  });
  const order = new RunOrder(), todo = [];
  for (const [b, list] of calls) {
    const ready = list.map((p) => ({ p, args: subs(p, "arguments").map(argumentOf) })).filter((x) => x.args.every((a) => a !== null));
    const d = ready.length ? pureDecoderOf(b) : null;
    if (!d) continue;
    for (const { p, args } of ready) {
      const value = d.call(args.map((a) => a.v));
      if (value === null || !decoderReady(d, p, order)) continue;
      todo.push({ p, value, effects: args.flatMap((a) => a.effect ? [a.effect] : []) });
      const fn = b.scope.getFunctionParent();
      if (fn) scopes.add(fn.block);
    }
  }
  for (const { p, value, effects } of todo) {
    const n = p.node, lit = at(libExports.stringLiteral(value), n), next = effects.length ? at(libExports.sequenceExpression([...effects, lit]), n) : lit;
    out.push({ rule: "pure-decoder", range: rangeOf(n), original: compact$1(n), replaced: compact$1(next) });
    p.replaceWith(next);
    p.skip();
  }
}
function literalOf(n) {
  if (libExports.isParenthesizedExpression(n)) return literalOf(n.expression);
  if (libExports.isSequenceExpression(n)) return literalOf(n.expressions[n.expressions.length - 1]);
  if (libExports.isUnaryExpression(n, { operator: "-" }) && libExports.isNumericLiteral(n.argument)) return n;
  return libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) ? n : null;
}
function inlineAliases(ast, scopes, out) {
  traverse$3.cache?.clear?.();
  const fns = [];
  traverse$3(ast, { Function(p) {
    if (scopes.has(p.node)) fns.push(p);
  } });
  const order = new RunOrder(), todo = [];
  for (const fn of fns) {
    for (const [name, b] of Object.entries(fn.scope.bindings)) {
      if (!b.referenced) continue;
      const w = singleWrite(b), value = w ? literalOf(w.value.node) : null;
      if (!w || !value) continue;
      for (const r of b.referencePaths) {
        if (!libExports.isIdentifier(r.node, { name }) || isCallee(r) || libExports.isUnaryExpression(r.parent, { operator: "delete" }) || libExports.isUnaryExpression(r.parent, { operator: "typeof" })) continue;
        if (order.after(w, r)) todo.push({ r, value, name });
      }
    }
  }
  for (const { r, value, name } of todo) {
    const n = r.node, parent = r.parent, lit = at(libExports.cloneNode(value, true, true), n);
    if (libExports.isObjectProperty(parent) && parent.shorthand && parent.value === n) parent.shorthand = false;
    out.push({ rule: "decoded-local", range: rangeOf(n), original: name, replaced: compact$1(lit) });
    r.replaceWith(lit);
    r.skip();
  }
}
function inlinePureDecoders(ast, state) {
  const out = [], { scopes } = state;
  if (!scopes) return out;
  if (hasCandidate$1(ast)) decodeCalls(ast, scopes, out);
  if (!scopes.size) {
    state.scopes = null;
    return out;
  }
  inlineAliases(ast, scopes, out);
  return out;
}
const unwrap = (n) => {
  let x = n;
  while (x && (libExports.isParenthesizedExpression(x) || libExports.isTSAsExpression?.(x) || libExports.isTSTypeAssertion?.(x))) x = x.expression;
  return x;
};
const numericValue = (n) => {
  const x = unwrap(n);
  if (!x) return null;
  if (libExports.isNumericLiteral(x)) return x.value;
  if (libExports.isUnaryExpression(x, { operator: "-" }) && libExports.isNumericLiteral(x.argument)) return -x.argument.value;
  if (libExports.isUnaryExpression(x, { operator: "+" }) && libExports.isNumericLiteral(x.argument)) return x.argument.value;
  return null;
};
const compact = (n) => generate(n, { compact: true, comments: false }).code;
function hasSelfReplacingReturn(n) {
  if (!libExports.isFunctionDeclaration(n) || !n.id || !libExports.isBlockStatement(n.body)) return false;
  return n.body.body.some((st) => {
    if (!libExports.isReturnStatement(st)) return false;
    const r = unwrap(st.argument);
    return !!r && libExports.isCallExpression(r) && libExports.isAssignmentExpression(unwrap(r.callee), { operator: "=" });
  });
}
function arrayOfHelper(fnPath) {
  const node = fnPath.node;
  if (!libExports.isFunctionDeclaration(node) || !node.id || !libExports.isBlockStatement(node.body)) return null;
  const ownName = node.id.name;
  let arrName = null, arr = null, ret = null;
  for (const st of node.body.body) {
    if (libExports.isVariableDeclaration(st)) {
      for (const d of st.declarations) {
        if (!libExports.isVariableDeclarator(d)) return null;
        if (libExports.isArrayExpression(d.init)) {
          if (arrName || !libExports.isIdentifier(d.id)) return null;
          if (d.init.elements.some((e) => !e || !libExports.isStringLiteral(e))) return null;
          arrName = d.id.name;
          arr = d.init.elements.map((e) => e.value);
        } else if (!libExports.isLiteral(d.init) && !libExports.isIdentifier(d.init)) return null;
      }
    } else if (libExports.isReturnStatement(st)) {
      if (ret) return null;
      ret = st.argument;
    } else return null;
  }
  if (!arrName || !arr || !ret) return null;
  let r = unwrap(ret);
  if (libExports.isCallExpression(r)) {
    if (r.arguments.length) return null;
    const callee = unwrap(r.callee);
    if (!libExports.isAssignmentExpression(callee, { operator: "=" }) || !libExports.isIdentifier(callee.left, { name: ownName }) || !libExports.isFunctionExpression(callee.right)) return null;
    const inner = callee.right;
    if (inner.params.length !== 0 || !libExports.isBlockStatement(inner.body) || inner.body.body.length !== 1) return null;
    const rr = inner.body.body[0];
    if (!libExports.isReturnStatement(rr)) return null;
    r = unwrap(rr.argument);
  }
  return libExports.isIdentifier(r, { name: arrName }) ? arr : null;
}
function decoderOf(fnPath) {
  const node = fnPath.node;
  if (!node.id || !libExports.isBlockStatement(node.body)) return null;
  const name = node.id.name;
  let tableName = null, helperName = null, helperCall = null, ret = null;
  for (const st of node.body.body) {
    if (libExports.isVariableDeclaration(st)) {
      for (const d of st.declarations) {
        if (!libExports.isVariableDeclarator(d) || !libExports.isIdentifier(d.id)) return null;
        if (libExports.isCallExpression(d.init) && libExports.isIdentifier(d.init.callee) && d.init.arguments.length === 0) {
          if (tableName) return null;
          tableName = d.id.name;
          helperName = d.init.callee.name;
          helperCall = d.init;
        } else if (!libExports.isLiteral(d.init) && !libExports.isIdentifier(d.init)) return null;
      }
    } else if (libExports.isReturnStatement(st)) {
      if (ret) return null;
      ret = st.argument;
    } else return null;
  }
  if (!tableName || !helperName || !helperCall || !ret) return null;
  const call = unwrap(ret);
  if (!libExports.isCallExpression(call)) return null;
  const callee = unwrap(call.callee);
  if (!libExports.isAssignmentExpression(callee, { operator: "=" }) || !libExports.isIdentifier(callee.left, { name }) || !libExports.isFunctionExpression(callee.right)) return null;
  const inner = callee.right;
  if (!libExports.isBlockStatement(inner.body) || inner.body.body.length !== 1) return null;
  const ir = inner.body.body[0];
  if (!libExports.isReturnStatement(ir)) return null;
  const member = unwrap(ir.argument);
  if (!libExports.isMemberExpression(member) || !member.computed || !libExports.isIdentifier(member.object, { name: tableName })) return null;
  if (inner.params.some((x) => !libExports.isIdentifier(x))) return null;
  const isInnerParam = (n) => libExports.isIdentifier(n) && inner.params.some((x) => libExports.isIdentifier(x, { name: n.name }));
  const prop = unwrap(member.property);
  let idxName = null, offset = 0;
  if (libExports.isAssignmentExpression(prop) && (prop.operator === "-=" || prop.operator === "+=") && isInnerParam(prop.left)) {
    const v = numericValue(prop.right);
    if (v === null) return null;
    idxName = prop.left.name;
    offset = prop.operator === "-=" ? v : -v;
  } else if (libExports.isBinaryExpression(prop) && (prop.operator === "-" || prop.operator === "+") && isInnerParam(prop.left)) {
    const v = numericValue(prop.right);
    if (v === null) return null;
    idxName = prop.left.name;
    offset = prop.operator === "-" ? v : -v;
  } else if (isInnerParam(prop)) {
    idxName = prop.name;
  } else return null;
  const innerIdx = inner.params.findIndex((x) => libExports.isIdentifier(x, { name: idxName }));
  const arg = call.arguments[innerIdx];
  if (!arg || !libExports.isIdentifier(arg)) return null;
  const outerParam = node.params.findIndex((x) => libExports.isIdentifier(x) && x.name === arg.name);
  if (outerParam < 0) return null;
  const hb = fnPath.scope.getBinding(helperName);
  if (!hb || !libExports.isFunctionDeclaration(hb.path.node)) return null;
  const table = arrayOfHelper(hb.path);
  if (!table) return null;
  return { table, offset, outerParam, helper: hb, helperCall, rotation: 0, rotationCall: null };
}
function decoderOfBinding(b, decoders, seen) {
  const direct = decoders.get(b);
  if (direct) return { decoder: direct, writes: [] };
  if (seen.has(b) || b.constantViolations.length) return null;
  seen.add(b);
  const w = singleWrite(b);
  if (!w || !libExports.isIdentifier(w.value.node)) return null;
  const next = w.value.scope.getBinding(w.value.node.name);
  const rest = next ? decoderOfBinding(next, decoders, seen) : null;
  return rest ? { decoder: rest.decoder, writes: [w, ...rest.writes] } : null;
}
function inlineLocalTableDecoders(ast) {
  if (!someNode(ast.program, hasSelfReplacingReturn)) return [];
  freshScopes(ast);
  const decoders = /* @__PURE__ */ new Map();
  traverse$3(ast, {
    FunctionDeclaration(p) {
      const name = p.node.id?.name;
      if (!name) return;
      const binding = p.scope.getBinding(name);
      if (!binding || binding.path.node !== p.node) return;
      const d = decoderOf(p);
      if (d) decoders.set(binding, d);
    }
  });
  if (!decoders.size) return [];
  const helperCalls = /* @__PURE__ */ new Set();
  for (const d of decoders.values()) helperCalls.add(d.helperCall);
  for (const [binding, d] of [...decoders]) {
    const holder = d.helper.path.isFunctionDeclaration() ? d.helper.path.node : null;
    let ok = !!holder && d.helper.constantViolations.every((v) => v.node.start != null && v.node.end != null && holder.start != null && holder.end != null && v.node.start >= holder.start && v.node.end <= holder.end);
    let rotation2 = null;
    if (ok) for (const ref of d.helper.referencePaths) {
      const par = ref.parentPath;
      if (par && helperCalls.has(par.node)) continue;
      if (par?.isCallExpression() && par.node.arguments.length === 1 && par.node.arguments[0] === ref.node && par.node.callee !== ref.node) {
        const off = tableRotationOffset(par, binding, d.table, d.offset);
        if (off === null || rotation2) {
          ok = false;
          break;
        }
        rotation2 = { offset: off, call: par.node };
        continue;
      }
      ok = false;
      break;
    }
    if (!ok) {
      decoders.delete(binding);
      continue;
    }
    if (rotation2) {
      d.rotation = rotation2.offset;
      d.rotationCall = rotation2.call;
    }
  }
  if (!decoders.size) return [];
  const order = new RunOrder();
  const todo = [];
  traverse$3(ast, {
    CallExpression(p) {
      const c = p.node.callee;
      if (!libExports.isIdentifier(c) || p.node.arguments.length !== 1) return;
      const arg = numericValue(p.node.arguments[0]);
      if (arg === null) return;
      const b = p.scope.getBinding(c.name);
      if (!b) return;
      const resolved = decoderOfBinding(b, decoders, /* @__PURE__ */ new Set());
      if (!resolved || !resolved.writes.every((w) => order.after(w, p))) return;
      const d = resolved.decoder;
      if (d.rotationCall && p.findParent((q) => q.node === d.rotationCall)) return;
      const index = arg - d.offset;
      if (!Number.isInteger(index) || index < 0 || index >= d.table.length) return;
      const value = d.table[(index + d.rotation) % d.table.length];
      if (typeof value !== "string") return;
      const lit = libExports.stringLiteral(value);
      lit.start = p.node.start ?? null;
      lit.end = p.node.end ?? null;
      lit.loc = p.node.loc ?? null;
      const original = compact(p.node);
      todo.push({ p, lit, range: { start: p.node.start ?? null, end: p.node.end ?? null }, original, replaced: compact(lit) });
    }
  });
  const out = [];
  for (const { p, lit, range: range2, original, replaced } of todo) {
    if (!p.node) continue;
    p.replaceWith(lit);
    out.push({ rule: "pure-decoder", range: range2, original, replaced });
  }
  return out;
}
const keyOf$1 = (p) => {
  if (p.computed) return null;
  const k = p.key;
  return libExports.isIdentifier(k) ? k.name : libExports.isStringLiteral(k) ? k.value : libExports.isNumericLiteral(k) ? String(k.value) : null;
};
function ignoresThis(fn) {
  let ok = true;
  libExports.traverseFast(fn, (n) => {
    if (libExports.isThisExpression(n) || libExports.isWithStatement(n) || libExports.isSuper(n) || (libExports.isCallExpression(n) || libExports.isOptionalCallExpression(n)) && libExports.isIdentifier(n.callee, { name: "eval" })) ok = false;
  });
  return ok;
}
class Definitions {
  exportsOf = /* @__PURE__ */ new Map();
  objects = /* @__PURE__ */ new Map();
  tables = /* @__PURE__ */ new Map();
  /** 表达式的值一定是哪个函数；不知道：null */
  resolve(expr, depth = 0) {
    if (depth > 8) return null;
    const p = strip(expr), n = p.node;
    if (libExports.isFunctionExpression(n) || libExports.isArrowFunctionExpression(n)) return p;
    if (libExports.isIdentifier(n)) {
      const b = p.scope.getBinding(n.name);
      if (!b) return null;
      if (b.kind === "hoisted") {
        if (depth && libExports.isProgram(b.scope.block)) return null;
        return libExports.isFunctionDeclaration(b.path.node) && !b.constantViolations.length && !evalMayWrite(b.scope.block, n.name) ? b.path : null;
      }
      const from = b.kind === "param" ? iifeArgument(b) : singleWrite(b)?.value;
      return from ? this.resolve(from, depth + 1) : null;
    }
    if (libExports.isMemberExpression(n)) {
      const k = memberName(n), v = k === null ? void 0 : this.members(sub(p, "object"), depth + 1)?.get(k);
      return !v ? null : libExports.isObjectMethod(v.node) ? v : this.resolve(v, depth + 1);
    }
    return null;
  }
  /** 一个对象有哪些属性（名字 → 值）；不知道：null */
  members(obj, depth) {
    const p = strip(obj), n = p.node;
    if (depth > 8) return null;
    if (libExports.isCallExpression(n)) return this.required(p, n);
    const b = libExports.isIdentifier(n) ? p.scope.getBinding(n.name) : void 0, w = singleWrite(b);
    if (!b || !w) return null;
    const v = strip(w.value);
    if (libExports.isCallExpression(v.node)) return this.required(v, v.node);
    return libExports.isObjectExpression(v.node) ? this.literal(b, v) : null;
  }
  /** e(21725)：那个模块导出的 */
  required(call, n) {
    const callee = strip(sub(call, "callee")), id2 = n.arguments[0];
    if (!libExports.isIdentifier(callee.node) || n.arguments.length !== 1 || !(libExports.isNumericLiteral(id2) || libExports.isStringLiteral(id2))) return null;
    const name = callee.node.name, b = callee.scope.getBinding(name), from = b?.scope.path;
    if (!b || !from || b.kind !== "param" || b.constantViolations.length || !libExports.isFunction(from.node) || !libExports.isIdentifier(from.node.params[2], { name }) || evalMayWrite(from.node, name)) return null;
    const target = this.moduleTable(from)?.get(String(id2.value));
    return target ? this.exported(target) : null;
  }
  /** 模块函数 (module, exports, require) 用 require.d 导出的名字 → 取值函数返回的表达式 */
  exported(fn) {
    const had = this.exportsOf.get(fn.node);
    if (had !== void 0) return had;
    this.exportsOf.set(fn.node, null);
    const ps = fn.node.params;
    if (ps.length !== 3 || ps.some((p) => !libExports.isIdentifier(p))) return null;
    const [mod, exp, req] = ps.map((p) => fn.scope.getOwnBinding(p.name));
    if (!mod || !exp || !req || mod === exp || [mod, exp, req].some((b) => b.constantViolations.length) || mod.referenced || evalMayWrite(fn.node, exp.identifier.name) || usesArguments(fn)) return null;
    const out = /* @__PURE__ */ new Map();
    const add = (k, getter) => {
      const g = getter.node;
      if (k === null || out.has(k) || !(libExports.isFunctionExpression(g) || libExports.isArrowFunctionExpression(g) || libExports.isObjectMethod(g, { kind: "method" })) || g.params.length) return false;
      let value = sub(getter, "body");
      if (libExports.isBlockStatement(value.node)) {
        const [first, ...more] = subs(value, "body");
        value = first && !more.length && libExports.isReturnStatement(first.node) && first.node.argument ? sub(first, "argument") : null;
      }
      if (!value) return false;
      out.set(k, value);
      return true;
    };
    for (const r of exp.referencePaths) {
      const call = r.parentPath;
      if (!call || !libExports.isCallExpression(call.node) || call.node.arguments[0] !== r.node) return null;
      const c = strip(sub(call, "callee"));
      if (!libExports.isMemberExpression(c.node) || !libExports.isIdentifier(c.node.object) || c.scope.getBinding(c.node.object.name) !== req) return null;
      const how = memberName(c.node), args = subs(call, "arguments"), what = args[1]?.node;
      if (how === "r" && args.length === 1) continue;
      if (how !== "d") return null;
      if (args.length === 3 && libExports.isStringLiteral(what)) {
        if (!add(what.value, strip(args[2]))) return null;
        continue;
      }
      if (args.length !== 2 || !libExports.isObjectExpression(what)) return null;
      for (const p of subs(args[1], "properties")) {
        if (libExports.isSpreadElement(p.node) || !add(keyOf$1(p.node), libExports.isObjectMethod(p.node) ? p : strip(sub(p, "value")))) return null;
      }
    }
    this.exportsOf.set(fn.node, out);
    return out;
  }
  /** var obj = { … }：只按名字读、没有传出去、没有改过；用 obj.x(…) 调用的都不碰 this（碰 this 的能改 obj） */
  literal(b, v) {
    const had = this.objects.get(b);
    if (had !== void 0) return had;
    this.objects.set(b, null);
    const out = /* @__PURE__ */ new Map();
    for (const p of subs(v, "properties")) {
      const n = p.node, k = libExports.isObjectProperty(n) || libExports.isObjectMethod(n, { kind: "method" }) ? keyOf$1(n) : null;
      if (k === null || k === "__proto__" || out.has(k)) return null;
      out.set(k, libExports.isObjectProperty(n) ? strip(sub(p, "value")) : p);
    }
    for (const r of b.referencePaths) {
      const m = r.parentPath;
      if (!m || !libExports.isMemberExpression(m.node) || m.node.object !== r.node || writesMember(m)) return null;
      const k = memberName(m.node), p = m.parent;
      if (k === null) return null;
      if ((libExports.isCallExpression(p) || libExports.isOptionalCallExpression(p)) && p.callee === m.node) {
        const f = out.get(k)?.node;
        if (!f || !libExports.isFunction(f) || !ignoresThis(f)) return null;
      }
    }
    this.objects.set(b, out);
    return out;
  }
  /**
   * 模块函数所在的模块表：编号 → 模块函数。认得的三种：(… = … || []).push([[块编号], { 编号: 函数 }])、
   * webpack 4 的 (function (modules) {…})({ 编号: 函数 }) / ([函数, 函数])、var modules = { 编号: 函数 }
   */
  moduleTable(fn) {
    const cached = this.tables.get(fn.node);
    if (cached !== void 0) return cached;
    const holder = libExports.isObjectMethod(fn.node) ? fn : libExports.isObjectProperty(fn.parent) && fn.parent.value === fn.node ? fn.parentPath : null;
    const box = holder ? holder.parentPath : fn.parentPath;
    let out = null;
    if (box && (holder ? libExports.isObjectExpression(box.node) : libExports.isArrayExpression(box.node)) && isModuleTable(box)) {
      out = /* @__PURE__ */ new Map();
      const list = !holder;
      for (const [i, p] of subs(box, list ? "elements" : "properties").entries()) {
        const n = p.node;
        if (list && !n) continue;
        const k = list ? String(i) : libExports.isObjectProperty(n) || libExports.isObjectMethod(n, { kind: "method" }) ? keyOf$1(n) : null;
        const f = libExports.isObjectProperty(n) ? strip(sub(p, "value")) : p;
        if (k === null || !libExports.isFunction(f.node) || out.has(k)) {
          out = null;
          break;
        }
        out.set(k, f);
      }
    }
    for (const f of out?.values() ?? [fn]) this.tables.set(f.node, out);
    return out;
  }
}
function isModuleTable(box) {
  const p = box.parent;
  if (libExports.isArrayExpression(p) && box.key === 1 && libExports.isArrayExpression(p.elements[0]) && p.elements[0].elements.every((x) => libExports.isNumericLiteral(x) || libExports.isStringLiteral(x))) {
    const call = box.parentPath.parent;
    return libExports.isCallExpression(call) && call.arguments[0] === p && libExports.isMemberExpression(call.callee) && memberName(call.callee) === "push";
  }
  if (libExports.isCallExpression(p)) return p.arguments[0] === box.node && libExports.isFunctionExpression(strip(sub(box.parentPath, "callee")).node);
  return libExports.isVariableDeclarator(p) && p.init === box.node;
}
const isZeroPair = (n) => libExports.isSequenceExpression(n) && n.expressions.length === 2 && libExports.isNumericLiteral(n.expressions[0], { value: 0 });
function needsValue(parent, key) {
  if (libExports.isCallExpression(parent) || libExports.isOptionalCallExpression(parent)) return key === "callee";
  if (libExports.isTaggedTemplateExpression(parent)) return key === "tag";
  return libExports.isUnaryExpression(parent) && (parent.operator === "delete" || parent.operator === "typeof");
}
function hasCandidate(ast) {
  return someNode(ast.program, (n) => {
    for (const key of libExports.VISITOR_KEYS[n.type]) {
      const child = n[key];
      if (Array.isArray(child) ? child.some(isZeroPair) : isZeroPair(child) && !needsValue(n, key)) return true;
    }
    return false;
  });
}
function insideWith(path) {
  return !!path.findParent((p) => !!p.parentPath?.isWithStatement() && p.key === "body");
}
const bare = (n) => libExports.isParenthesizedExpression(n) ? bare(n.expression) : n;
function shortText(n) {
  if (typeof n.start === "number" && typeof n.end === "number" && n.end - n.start > 5e3) return "（很长的一段代码，原样保留）";
  const text = generate(n, { compact: true, comments: false }).code;
  return text.length > 400 ? text.slice(0, 400) + "…" : text;
}
function unwrapped(n) {
  const x = n.expressions[1], value = shortText(x);
  if (typeof x.start !== "number" && typeof n.start === "number") {
    x.start = n.start;
    x.end = n.end;
    x.loc = n.loc;
  }
  libExports.inheritLeadingComments(x, n.expressions[0]);
  libExports.inheritTrailingComments(x, n.expressions[0]);
  return { range: { start: n.start ?? null, end: n.end ?? null }, original: "0," + value, replaced: value, node: x };
}
function unwrapValueSequences(ast) {
  const out = [];
  if (!hasCandidate(ast)) return out;
  traverse$3(ast, {
    SequenceExpression: {
      // 从里往外：(0, (0, x)) 两层都去掉
      exit(path) {
        const n = path.node;
        if (!isZeroPair(n)) return;
        let top = path;
        while (top.parentPath?.isParenthesizedExpression()) top = top.parentPath;
        if (!top.parent || needsValue(top.parent, top.key)) return;
        const x = n.expressions[1];
        if (libExports.isIdentifier(bare(x), { name: "eval" }) || insideWith(path)) return;
        if (libExports.isExpressionStatement(top.parent) && libExports.isStringLiteral(bare(x))) return;
        out.push(unwrapped(n));
        path.replaceWith(x);
      }
    }
  });
  return out;
}
function unwrapSafeCallees(ast) {
  const out = [];
  const target = (n) => {
    const c = n && bare(n);
    return isZeroPair(c) && (libExports.isMemberExpression(bare(c.expressions[1])) || libExports.isIdentifier(bare(c.expressions[1]))) ? bare(c.expressions[1]) : null;
  };
  if (!someNode(ast.program, (n) => n.type === "CallExpression" && !!target(n.callee))) return out;
  freshScopes(ast);
  const todo = [], defs = new Definitions(), known = /* @__PURE__ */ new Map();
  traverse$3(ast, {
    CallExpression(p) {
      const x = target(p.node.callee);
      if (!x || libExports.isIdentifier(x, { name: "eval" }) || insideWith(p)) return;
      const callee = strip(p.get("callee")), fn = defs.resolve(subs(callee, "expressions")[1]);
      if (!fn) return;
      let safe = known.get(fn.node);
      if (safe === void 0) {
        safe = ignoresThis(fn.node);
        known.set(fn.node, safe);
      }
      if (safe) todo.push(callee);
    }
  });
  for (const p of todo) {
    const n = p.node;
    out.push(unwrapped(n));
    p.replaceWith(n.expressions[1]);
  }
  return out;
}
const PURE_GLOBALS = /* @__PURE__ */ new Set([
  "parseInt",
  "parseFloat",
  "String",
  "Number",
  "Boolean",
  "Math",
  "Array",
  "RegExp",
  "isNaN",
  "isFinite",
  "decodeURIComponent",
  "encodeURIComponent",
  "decodeURI",
  "encodeURI",
  "escape",
  "unescape",
  "atob",
  "btoa",
  "undefined",
  "NaN",
  "Infinity",
  "arguments"
]);
const within = (n, outer) => !!n && typeof n.start === "number" && typeof n.end === "number" && typeof outer.start === "number" && typeof outer.end === "number" && n.start >= outer.start && n.end <= outer.end;
const insideAny = (n, outers) => outers.some((o) => within(n, o));
const stringArray = (n) => libExports.isArrayExpression(n) && n.elements.length >= 2 && n.elements.every((e) => libExports.isStringLiteral(e));
function functionNode(b) {
  if (b.path.isFunctionDeclaration()) return b.path.node;
  if (b.kind === "var" && b.path.isVariableDeclarator() && (libExports.isFunctionExpression(b.path.node.init) || libExports.isArrowFunctionExpression(b.path.node.init))) return b.path.node.init;
  return null;
}
function arrayHolder(b) {
  if (b.path.isFunctionDeclaration()) {
    let found = false;
    libExports.traverseFast(b.path.node.body, (x) => {
      if (!found && stringArray(x)) found = true;
    });
    return found ? b.path.node : null;
  }
  if (b.kind === "var" && b.path.isVariableDeclarator() && stringArray(b.path.node.init)) return b.path.node;
  return null;
}
function rotationCallOf(call, aName) {
  const callee = call.node.callee;
  if (!libExports.isFunctionExpression(callee)) return false;
  const args = call.node.arguments;
  if (args.length < 1 || !libExports.isIdentifier(args[0], { name: aName })) return false;
  if (!args.slice(1).every((a) => libExports.isNumericLiteral(a) || libExports.isStringLiteral(a) || libExports.isUnaryExpression(a, { operator: "-" }) && libExports.isNumericLiteral(a.argument))) return false;
  let push = false, shift = false;
  libExports.traverseFast(callee.body, (x) => {
    if (!libExports.isCallExpression(x) || !libExports.isMemberExpression(x.callee)) return;
    const p = x.callee.property;
    const name = libExports.isIdentifier(p) && !x.callee.computed ? p.name : libExports.isStringLiteral(p) ? p.value : "";
    if (name === "push") push = true;
    if (name === "shift") shift = true;
  });
  return push && shift;
}
function selfContained(root, allowed) {
  const node = root.node;
  let ok = true;
  const own = (b) => !!b && within(b.path.node, node);
  const rootOf2 = (n) => {
    let cur = n;
    while (libExports.isMemberExpression(cur) || libExports.isOptionalMemberExpression(cur)) cur = cur.object;
    return libExports.isIdentifier(cur) ? cur : null;
  };
  const writableOk = (p, target) => {
    const id2 = rootOf2(target);
    if (!id2) return false;
    const b = p.scope.getBinding(id2.name);
    return own(b) || !!b && allowed.has(b);
  };
  root.traverse({
    ThisExpression(p) {
      ok = false;
      p.stop();
    },
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const b = p.scope.getBinding(p.node.name);
      if (b ? own(b) || allowed.has(b) : PURE_GLOBALS.has(p.node.name)) return;
      ok = false;
      p.stop();
    },
    AssignmentExpression(p) {
      if (!writableOk(p, p.node.left)) {
        ok = false;
        p.stop();
      }
    },
    UpdateExpression(p) {
      if (!writableOk(p, p.node.argument)) {
        ok = false;
        p.stop();
      }
    },
    UnaryExpression(p) {
      if (p.node.operator === "delete" && !writableOk(p, p.node.argument)) {
        ok = false;
        p.stop();
      }
    }
  });
  return ok;
}
function dynamicCodeOutside(ast, skip) {
  let risk = false;
  traverse$3(ast, {
    WithStatement(p) {
      if (!insideAny(p.node, skip)) risk = true;
    },
    "Identifier|MemberExpression"(p) {
      if (risk || insideAny(p.node, skip)) return;
      let name = "";
      if (p.isIdentifier()) {
        if (!p.isReferencedIdentifier() || p.scope.getBinding(p.node.name)) return;
        name = p.node.name;
      } else if (p.isMemberExpression()) {
        const pr = p.node.property;
        name = libExports.isIdentifier(pr) && !p.node.computed ? pr.name : libExports.isStringLiteral(pr) ? pr.value : "";
      }
      if (name !== "eval" && name !== "Function") return;
      let callee = p;
      if (p.parentPath?.isSequenceExpression() && p.parentPath.node.expressions[p.parentPath.node.expressions.length - 1] === p.node) callee = p.parentPath;
      const call = callee.parentPath;
      if (call && (call.isCallExpression() || call.isNewExpression()) && call.node.callee === callee.node) {
        if (call.node.arguments.every((a) => libExports.isStringLiteral(a))) return;
      }
      risk = true;
    }
  });
  return risk;
}
function namedInStrings(ast, names, skip) {
  let hit = false;
  libExports.traverseFast(ast, (x) => {
    if (hit || insideAny(x, skip)) return;
    const s = libExports.isStringLiteral(x) ? x.value : libExports.isTemplateElement(x) ? x.value.cooked ?? x.value.raw : null;
    if (s && names.some((n) => s.includes(n))) hit = true;
  });
  return hit;
}
function unusedDecoderAliases(decoder, inside2) {
  const queue = [decoder];
  for (const source of queue) {
    for (const ref of source.referencePaths) {
      if (source === decoder && insideAny(ref.node, inside2)) continue;
      const d = ref.parentPath;
      if (!d?.isVariableDeclarator() || d.node.init !== ref.node || !libExports.isIdentifier(d.node.id)) return null;
      const decl = d.parentPath;
      if (!decl.isVariableDeclaration({ kind: "const" }) || decl.listKey !== "body") return null;
      const alias = d.scope.getBinding(d.node.id.name);
      if (!alias || alias.path !== d || !alias.constant) return null;
      if (source !== decoder) {
        const stmt = source.path.parentPath;
        if (source.path.key !== 0 || stmt.key !== 0 || (source.path.node.end ?? Infinity) > (ref.node.start ?? -1)) return null;
      }
      queue.push(alias);
    }
  }
  return queue.slice(1);
}
function removeDeadDecoders(ast) {
  freshScopes(ast);
  const out = [];
  const arrays = [];
  traverseWhere(ast, stringArray, {
    Scope(p) {
      for (const b of Object.values(p.scope.bindings)) {
        if (b.scope === p.scope && arrayHolder(b) && !arrays.includes(b)) arrays.push(b);
      }
    }
  });
  for (const A of arrays) {
    const holder = arrayHolder(A);
    if (!holder || !A.path.node) continue;
    const rotations = [];
    for (const r of A.referencePaths) {
      const call = r.parentPath;
      if (call?.isCallExpression() && call.node.arguments[0] === r.node && rotationCallOf(call, A.identifier.name)) {
        const host = call.parentPath;
        const stmt = host?.isExpressionStatement() ? host : host?.isSequenceExpression() && host.parentPath?.isExpressionStatement() ? host.parentPath : null;
        if (stmt) rotations.push(call);
      }
    }
    const Ds = [];
    const aliases = [];
    const nodes = () => [holder, ...rotations.map((r) => r.node), ...Ds.map((d) => functionNode(d)).filter(Boolean), ...Ds.map((d) => d.path.node)];
    let grew = true;
    while (grew) {
      grew = false;
      for (const X of Object.values(A.scope.bindings)) {
        if (X === A || Ds.includes(X)) continue;
        const fn = functionNode(X);
        if (!fn) continue;
        const declNode = X.path.node;
        const usesMachinery = [A, ...Ds].some((m) => m.referencePaths.some((r) => within(r.node, declNode)));
        if (!usesMachinery) continue;
        const inside2 = [...nodes(), declNode];
        if (!X.constantViolations.every((v) => insideAny(v.node, inside2))) continue;
        const unused = unusedDecoderAliases(X, inside2);
        if (!unused) continue;
        aliases.push(...unused);
        Ds.push(X);
        grew = true;
      }
    }
    if (Ds.length === 0) continue;
    const all = nodes();
    if (!A.referencePaths.every((r) => insideAny(r.node, all)) || !A.constantViolations.every((v) => insideAny(v.node, all))) continue;
    const allowed = /* @__PURE__ */ new Set([A, ...Ds]);
    const holderPath = A.path;
    if (!selfContained(holderPath, allowed)) continue;
    if (!Ds.every((d) => selfContained(d.path, allowed))) continue;
    if (!rotations.every((r) => selfContained(r, allowed))) continue;
    const names = [A, ...Ds, ...aliases].map((b) => b.identifier.name);
    if (namedInStrings(ast, names, all)) continue;
    if (dynamicCodeOutside(ast, all)) continue;
    const global2 = A.scope.path.isProgram();
    const rec2 = { removed: [], names, global: global2 };
    const note = (n, what) => {
      rec2.removed.push({ start: n.start ?? null, end: n.end ?? null, text: what, what });
    };
    for (const alias of aliases.reverse()) {
      note(alias.path.node, "（删除：解码别名 " + alias.identifier.name + " 已没有调用）");
      alias.path.remove();
    }
    for (const r of rotations) {
      note(r.node, "（删除：旋转字符串数组 " + A.identifier.name + " 的代码，只改动这个数组）");
      const host = r.parentPath;
      if (host.isSequenceExpression() && host.node.expressions.length > 1) r.remove();
      else (host.isExpressionStatement() ? host : r).remove();
    }
    for (const d of Ds) {
      note(d.path.node, "（删除：解码函数 " + d.identifier.name + "，解码调用都已换成值，别处没有引用）");
      d.path.remove();
    }
    note(holder, "（删除：字符串数组 " + A.identifier.name + "，只有解码函数和旋转代码用它）");
    holderPath.remove();
    out.push(rec2);
  }
  return out;
}
const WINDOW_PROPS = /* @__PURE__ */ new Set(["location", "name", "status", "defaultStatus", "opener", "length", "origin", "closed", "top", "parent", "self", "frames", "document", "history", "navigator"]);
function followsIsolatedRotation(p) {
  const seq = p.parentPath;
  if (!seq.isSequenceExpression() || seq.node.expressions.length !== 2 || seq.node.expressions[1] !== p.node || !seq.parentPath.isExpressionStatement() || !seq.parentPath.parentPath.isProgram()) return false;
  const [call] = seq.get("expressions");
  if (!call.isCallExpression()) return false;
  const arg = call.node.arguments[0];
  if (!libExports.isIdentifier(arg) || !rotationCallOf(call, arg.name)) return false;
  const table = call.scope.getBinding(arg.name);
  if (!table?.path.isFunctionDeclaration() || !arrayHolder(table)) return false;
  const allowed = /* @__PURE__ */ new Set([table]);
  for (const ref of table.referencePaths) {
    const fn = ref.getFunctionParent();
    if (!fn?.isFunctionDeclaration() || !fn.node.id || !fn.parentPath.isProgram()) continue;
    const binding = table.scope.getBinding(fn.node.id.name);
    if (binding?.path === fn) allowed.add(binding);
  }
  const group = [...allowed];
  const inside2 = [call.node, ...group.map((b) => b.path.node)];
  return selfContained(call, allowed) && group.every((b) => b.constantViolations.every((v) => insideAny(v.node, inside2)) && selfContained(b.path, allowed));
}
function implicitGlobalAssignments(ast) {
  freshScopes(ast);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const plain = (n) => n.operator === "=" && libExports.isIdentifier(n.left) && !/^on[a-z]+$/.test(n.left.name) && !WINDOW_PROPS.has(n.left.name);
  traverseWhere(ast, (n) => n.type === "AssignmentExpression" && plain(n), {
    AssignmentExpression(p) {
      const left = p.node.left;
      if (!plain(p.node) || !libExports.isIdentifier(left)) return;
      const name = left.name;
      if (seen.has(name) || p.scope.getBinding(name)) return;
      seen.add(name);
      out.push({ name, id: left, afterRotation: libExports.isObjectExpression(p.node.right) && followsIsolatedRotation(p) });
    }
  });
  return out;
}
const OBF = /^(?:[A-Za-z]\d*_)?_0x[0-9a-fA-F]{2,}$/;
const RESERVED$1 = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval undefined NaN Infinity".split(" "));
const ITER_METHODS = /* @__PURE__ */ new Set(["forEach", "map", "filter", "some", "every", "find", "findIndex", "flatMap", "findLast", "findLastIndex"]);
const lowerFirst = (s) => s ? s[0].toLowerCase() + s.slice(1) : s;
const readable = (s) => !!s && /^[A-Za-z][A-Za-z0-9]{1,30}$/.test(s) && !OBF.test(s) && !/^_0x/.test(s);
const lastName = (n) => {
  if (!n) return null;
  if (libExports.isIdentifier(n)) return n.name;
  if (libExports.isMemberExpression(n) && !n.computed && libExports.isIdentifier(n.property)) return n.property.name;
  if (libExports.isMemberExpression(n) && n.computed && libExports.isStringLiteral(n.property)) return n.property.value;
  return null;
};
const ABBR = /* @__PURE__ */ new Map([["XMLHttpRequest", "xhr"], ["RegExp", "re"], ["HTMLElement", "el"], ["FormData", "formData"], ["URLSearchParams", "params"]]);
function propsOf(b) {
  const props = /* @__PURE__ */ new Set();
  let index = false, called = false, numericCalls = 0, otherCalls = 0;
  for (const r of b.referencePaths) {
    const p = r.parentPath;
    if (!p) continue;
    if (p.isMemberExpression() && p.node.object === r.node) {
      if (!p.node.computed && libExports.isIdentifier(p.node.property)) props.add(p.node.property.name);
      else if (p.node.computed && libExports.isStringLiteral(p.node.property)) props.add(p.node.property.value);
      else if (p.node.computed) index = true;
    } else if ((p.isCallExpression() || p.isNewExpression()) && p.node.callee === r.node) {
      called = true;
      if (p.node.arguments.length > 0 && p.node.arguments.every((a) => libExports.isNumericLiteral(a) || libExports.isStringLiteral(a))) numericCalls++;
      else otherCalls++;
    }
  }
  return { props, index, called, calledWithNumbersOnly: numericCalls > 0 && otherCalls === 0 };
}
function callbackParamName(fn, idx) {
  const parent = fn.parentPath;
  if (!parent) return null;
  if (parent.isAssignmentExpression({ operator: "=" }) && parent.node.right === fn.node && libExports.isMemberExpression(parent.node.left)) {
    const prop = lastName(parent.node.left);
    if (prop && /^on[a-z]+$/.test(prop)) {
      const obj = lastName(parent.node.left.object);
      if (prop === "onerror" && (obj === "window" || obj === "self" || obj === "globalThis")) return ["message", "source", "lineno", "colno", "error"][idx] ?? null;
      return idx === 0 ? "event" : null;
    }
  }
  if (parent.isNewExpression() && libExports.isIdentifier(parent.node.callee, { name: "Promise" })) return ["resolve", "reject"][idx] ?? null;
  if (!parent.isCallExpression() || !parent.node.arguments.includes(fn.node)) return null;
  const argIdx = parent.node.arguments.indexOf(fn.node);
  const m = lastName(parent.node.callee);
  if (!m) return null;
  if (m === "then") return argIdx === 0 ? ["result"][idx] ?? null : ["error"][idx] ?? null;
  if (m === "catch") return ["error"][idx] ?? null;
  if (m === "finally") return null;
  if (ITER_METHODS.has(m)) return ["item", "index", "list"][idx] ?? null;
  if (m === "reduce" || m === "reduceRight") return ["acc", "item", "index", "list"][idx] ?? null;
  if (m === "sort") return ["a", "b"][idx] ?? null;
  if (m === "addEventListener" || m === "on" || m === "once" || m === "off") return ["event"][idx] ?? null;
  if (m === "replace" || m === "replaceAll") return ["match"][idx] ?? null;
  if (m === "setTimeout" || m === "setInterval" || m === "requestAnimationFrame") return null;
  return null;
}
const STRING_ONLY_PROPS = ["charCodeAt", "charAt", "codePointAt", "toUpperCase", "toLowerCase", "substr", "substring", "trim", "trimStart", "trimEnd", "padStart", "padEnd", "localeCompare", "normalize"];
const DOM_NODE_PROPS = ["parentNode", "appendChild", "removeChild", "insertBefore", "setAttribute", "getAttribute", "removeAttribute", "clearAttributes", "classList", "innerHTML", "childNodes", "nodeType", "tagName"];
function elementName(values) {
  if (values.length === 0) return null;
  let tag;
  for (const v of values) {
    if (!libExports.isCallExpression(v) || !libExports.isMemberExpression(v.callee) || lastName(v.callee) !== "createElement") return null;
    const a = v.arguments[0];
    const name = libExports.isStringLiteral(a) ? a.value.toLowerCase() : null;
    tag = tag === void 0 ? name : tag === name ? tag : null;
  }
  if (tag === "a") return "anchor";
  return tag && /^[a-z][a-z0-9]+$/.test(tag) && libExports.isValidIdentifier(tag) ? tag : "el";
}
let observedKeysAt = null;
function roleOf(info, b) {
  const st = b.identifier.start;
  const extra = observedKeysAt && typeof st === "number" ? observedKeysAt(st) : void 0;
  if (!extra || !extra.size) return roleFromProps(info);
  return roleFromProps({ ...info, props: /* @__PURE__ */ new Set([...info.props, ...extra]) });
}
function roleFromProps(info) {
  const p = info.props;
  if (p.has("exports")) return "module";
  if (p.has("ajax") || p.has("extend") && p.has("each")) return "jq";
  if (!(p.has("open") && p.has("send")) && DOM_NODE_PROPS.some((k) => p.has(k))) return "el";
  if (p.has("open") && p.has("send") || p.has("setRequestHeader") || p.has("onreadystatechange") || p.has("getResponseHeader") || p.has("responseText")) return "xhr";
  if (p.has("url") && (p.has("method") || p.has("headers") || p.has("baseURL"))) return "config";
  if (p.has("data") && (p.has("status") || p.has("statusText")) && !p.has("url") && !p.has("method")) return "response";
  if (p.has("response") || p.has("message") && p.has("stack")) return "error";
  if (STRING_ONLY_PROPS.some((k) => p.has(k))) return "str";
  if (p.has("length") && (info.index || p.has("push") || p.has("pop") || p.has("shift") || p.has("slice") || p.has("splice") || p.has("forEach") || p.has("map") || p.has("join"))) return "list";
  if (p.has("then") && p.size <= 2) return "promise";
  if (p.has("prototype")) return "ctor";
  if (p.has("preventDefault") || p.has("stopPropagation") || p.has("target") && p.has("type")) return "event";
  return null;
}
function nameFromInit(init) {
  if (!init) return null;
  if (libExports.isNewExpression(init)) {
    const c = lastName(init.callee);
    if (c && ABBR.has(c)) return ABBR.get(c);
    return readable(c) ? lowerFirst(c) : null;
  }
  if (libExports.isCallExpression(init)) {
    const callee = init.callee;
    if (libExports.isIdentifier(callee) && /^(require|requireModule|__webpack_require__)$/.test(callee.name) && init.arguments.length === 1 && (libExports.isNumericLiteral(init.arguments[0]) || libExports.isStringLiteral(init.arguments[0]))) return "mod";
    const m = lastName(callee);
    const obj = libExports.isMemberExpression(callee) ? lastName(callee.object) : null;
    if (obj === "JSON" && m === "parse") return "data";
    if (obj === "JSON" && m === "stringify") return "json";
    if (m === "create" && readable(obj)) return lowerFirst(obj);
    if (m && /^get[A-Z]\w*$/.test(m)) return lowerFirst(m.slice(3));
    if (m && /^(querySelector|getElementById|createElement|closest)$/.test(m)) return "el";
    if (m && /^(querySelectorAll|getElementsByClassName|getElementsByTagName)$/.test(m)) return "els";
    if (m === "split") return "parts";
    if (m && /^(join|toString|toLowerCase|toUpperCase|trim|substring|substr|slice|replace|padStart|padEnd)$/.test(m)) return "str";
    if (m && /^(filter|map|concat|keys|values|entries|from)$/.test(m)) return "list";
    if (m === "then") return "promise";
    if (m === "bind") return "fn";
    if (readable(m) && libExports.isMemberExpression(callee)) return lowerFirst(m) + "Result";
    return null;
  }
  if (libExports.isMemberExpression(init)) {
    const n = lastName(init);
    return readable(n) ? lowerFirst(n) : null;
  }
  if (libExports.isStringLiteral(init) || libExports.isTemplateLiteral(init)) return "str";
  if (libExports.isNumericLiteral(init)) return "num";
  if (libExports.isBooleanLiteral(init)) return "flag";
  if (libExports.isArrayExpression(init)) return "list";
  if (libExports.isObjectExpression(init)) return "obj";
  if (libExports.isFunctionExpression(init) || libExports.isArrowFunctionExpression(init)) return "fn";
  const boolish = (n) => libExports.isBinaryExpression(n) && /^(==|!=|===|!==|<|>|<=|>=|instanceof|in)$/.test(n.operator) || libExports.isUnaryExpression(n, { operator: "!" }) || libExports.isLogicalExpression(n) && n.operator !== "??" && boolish(n.right);
  if (boolish(init)) return "flag";
  if (libExports.isThisExpression(init)) return "self";
  if (libExports.isIdentifier(init) && readable(init.name)) return init.name === "window" ? "win" : lowerFirst(init.name.replace(/_?\d+$/, "")) || "val";
  return null;
}
function fnRoleName(fn) {
  if (!fn || !(libExports.isFunctionExpression(fn) || libExports.isArrowFunctionExpression(fn) || libExports.isFunctionDeclaration(fn))) return null;
  let aes = false, rsa = false, enc = false, dec = false, sign = false, verify = false, hash = false;
  const scan = (n) => {
    libExports.traverseFast(n, (x) => {
      if (x !== fn && (libExports.isFunctionExpression(x) || libExports.isArrowFunctionExpression(x) || libExports.isFunctionDeclaration(x))) return;
      if (libExports.isMemberExpression(x) || libExports.isIdentifier(x)) {
        const nm = libExports.isIdentifier(x) ? x.name : lastName(x);
        if (nm === "AES" || nm === "DES" || nm === "TripleDES" || nm === "SM4") aes = true;
        if (nm === "JSEncrypt" || nm === "RSAKey" || nm === "KEYUTIL" || /RSA/.test(String(nm))) rsa = true;
      }
      if (libExports.isStringLiteral(x) && /RSA/i.test(x.value)) rsa = true;
      if (libExports.isNewExpression(x) && /Signature$/.test(String(lastName(x.callee)))) sign = true;
      if (!libExports.isCallExpression(x)) return;
      const m = lastName(x.callee);
      if (!m) return;
      if (m === "encrypt") enc = true;
      else if (m === "decrypt") dec = true;
      else if (m === "sign" || m === "signString") sign = true;
      else if (m === "verify") verify = true;
      else if (/^(md5|sha1|sha256|sha512|SHA1|SHA256|SHA512|MD5|HmacSHA256|HmacSHA1|HmacMD5)$/.test(m)) hash = true;
    });
  };
  scan(fn);
  const algo = aes ? "aes" : rsa ? "rsa" : "";
  if (sign) return algo === "rsa" ? "rsaSign" : "makeSign";
  if (verify) return "verifySign";
  if (enc && !dec) return algo ? algo + "Encrypt" : "encrypt";
  if (dec && !enc) return algo ? algo + "Decrypt" : "decrypt";
  if (hash) return "hash";
  return null;
}
function functionDeclName(b) {
  for (const r of b.referencePaths) {
    const p = r.parentPath;
    if (p?.isAssignmentExpression() && p.node.right === r.node) {
      const n = lastName(p.node.left);
      if (readable(n)) return lowerFirst(n);
    }
    if (p?.isObjectProperty() && p.node.value === r.node) {
      const k = libExports.isIdentifier(p.node.key) ? p.node.key.name : libExports.isStringLiteral(p.node.key) ? p.node.key.value : null;
      if (readable(k)) return lowerFirst(k);
    }
  }
  return null;
}
const keyOf = (p) => libExports.isIdentifier(p.key) && !p.computed ? p.key.name : libExports.isStringLiteral(p.key) ? p.key.value : null;
const keysOf = (o) => {
  const k = /* @__PURE__ */ new Set();
  for (const p of o.properties) if (libExports.isObjectProperty(p) || libExports.isObjectMethod(p)) {
    const n = keyOf(p);
    if (n) k.add(n);
  }
  return k;
};
function isRequestOptions(o) {
  const k = keysOf(o);
  return k.has("url") && ["type", "method", "dataType", "contentType", "success", "headers", "data", "body"].some((x) => k.has(x));
}
const isFetchOptions = (op) => {
  const c = op.parentPath;
  return !!c && c.isCallExpression() && c.node.arguments[1] === op.node && lastName(c.node.callee) === "fetch";
};
function unwrapPassthrough(r) {
  let cur = r;
  for (let k = 0; k < 3; k++) {
    const p = cur.parentPath;
    if (!p) break;
    if (p.isCallExpression() && p.node.arguments[0] === cur.node) {
      const c = p.node.callee;
      const m = lastName(c);
      const obj = libExports.isMemberExpression(c) ? lastName(c.object) : null;
      if (obj === "JSON" && m === "stringify" || libExports.isIdentifier(c) && /^(String|encodeURIComponent|encodeURI|escape)$/.test(c.name)) {
        cur = p;
        continue;
      }
    }
    if (p.isMemberExpression() && p.node.object === cur.node && lastName(p.node) === "toString" && p.parentPath?.isCallExpression()) {
      cur = p.parentPath;
      continue;
    }
    break;
  }
  return cur;
}
function keyToName(key, isBool = false) {
  const parts = key.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return null;
  let n = parts.map((w, i) => {
    const lw = /^[A-Z0-9]+$/.test(w) ? w.toLowerCase() : w;
    return i === 0 ? lowerFirst(lw) : lw[0].toUpperCase() + lw.slice(1);
  }).join("");
  if (/^\d/.test(n)) n = "v" + n;
  if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(n)) return null;
  if (RESERVED$1.has(n) || CONTEXTUAL.has(n)) n = isBool ? "is" + n[0].toUpperCase() + n.slice(1) : n + "Value";
  return n;
}
const CONTEXTUAL = /* @__PURE__ */ new Set(["async", "await", "get", "set", "of", "static", "let", "yield", "type", "from", "as"]);
function usageOf(b) {
  let fieldKey = null;
  let stringified = false;
  for (const r of b.referencePaths) {
    const v = unwrapPassthrough(r);
    if (v !== r) stringified = true;
    const p = v.parentPath;
    if (!p) continue;
    if (p.isObjectProperty() && p.node.value === v.node) {
      const key = keyOf(p.node);
      const op = p.parentPath;
      if (key && op?.isObjectExpression() && (isRequestOptions(op.node) || isFetchOptions(op))) {
        if (key === "data" || key === "body") return { strong: "requestBody", fieldKey, stringified };
        if (key === "url") return { strong: "url", fieldKey, stringified };
        if (key === "headers") return { strong: "headers", fieldKey, stringified };
      }
      if (key && !fieldKey) fieldKey = key;
      continue;
    }
    if ((p.isCallExpression() || p.isNewExpression()) && p.node.arguments.includes(v.node)) {
      const idx = p.node.arguments.indexOf(v.node);
      const callee = p.node.callee;
      const m = lastName(callee);
      const obj = libExports.isMemberExpression(callee) ? lastName(callee.object) : null;
      if (m === "send" && p.node.arguments.length === 1 && libExports.isMemberExpression(callee)) return { strong: "requestBody", fieldKey, stringified };
      if (m === "fetch" && idx === 0) return { strong: "url", fieldKey, stringified };
      if (m === "open" && idx === 1 && p.node.arguments.length >= 2 && libExports.isMemberExpression(callee)) return { strong: "url", fieldKey, stringified };
      if (m && /^(post|put|patch)$/.test(m) && obj && /^(\$|jQuery|axios|http|request)$/.test(obj)) return { strong: idx === 0 ? "url" : idx === 1 ? "requestBody" : null, fieldKey, stringified };
      if (m && /^(get|delete|head|getJSON)$/.test(m) && obj && /^(\$|jQuery|axios|http)$/.test(obj) && idx === 0 && v === r) return { strong: "url", fieldKey, stringified };
    }
  }
  return { strong: null, fieldKey, stringified };
}
function nameFromGetter(init) {
  if (!libExports.isCallExpression(init) || init.arguments.length < 1 || !libExports.isStringLiteral(init.arguments[0])) return null;
  const m = lastName(init.callee);
  if (!m || !/^(cookie|getItem|getAttribute|get|getCookie|getParam|getQueryString|getQuery|getUrlParam|getQueryParam|param|query|attr|data)$/i.test(m)) return null;
  if (init.arguments.length > 1 && /^(cookie|attr|data|getAttribute)$/.test(m)) return null;
  return keyToName(init.arguments[0].value);
}
function nameFromCrypto(init) {
  if (!libExports.isCallExpression(init)) return null;
  let c = init.callee;
  if (libExports.isMemberExpression(c) && lastName(c) === "toString" && libExports.isCallExpression(c.object)) c = c.object.callee;
  const m = lastName(c);
  if (!m) return null;
  if (/^encrypt$/i.test(m)) return "encrypted";
  if (/^decrypt$/i.test(m)) return "decrypted";
  if (/^(md5|sha1|sha256|sha512|sha224|sha384|hmacmd5|hmacsha1|hmacsha256|hmacsha512)$/i.test(m)) return "digest";
  if (m === "btoa") return "base64Str";
  if (m === "atob") return "decodedStr";
  return null;
}
const GENERIC = /* @__PURE__ */ new Set(["str", "num", "flag", "list", "obj", "fn", "self", "val", "json", "parts", "el", "els", "promise"]);
function assignedValues(b) {
  const out = [];
  if (b.path.isVariableDeclarator() && b.path.node.init) out.push(b.path.node.init);
  for (const v of b.constantViolations) if (v.isAssignmentExpression({ operator: "=" }) && libExports.isIdentifier(v.node.left)) out.push(v.node.right);
  return out;
}
function ajaxCallbackParamName(fn, idx) {
  const prop = fn.parentPath;
  if (!prop?.isObjectProperty() || prop.node.value !== fn.node) return null;
  const op = prop.parentPath;
  if (!op?.isObjectExpression() || !isRequestOptions(op.node)) return null;
  const key = keyOf(prop.node);
  if (key === "success") return ["response", "textStatus", "xhr"][idx] ?? null;
  if (key === "error") return ["xhr", "textStatus", "errorThrown"][idx] ?? null;
  if (key === "complete") return ["xhr", "textStatus"][idx] ?? null;
  if (key === "beforeSend") return ["xhr", "settings"][idx] ?? null;
  return null;
}
function hintFor(b) {
  const kind = b.kind;
  if (kind === "param") {
    const fn = b.scope.path;
    const params = fn.node.params;
    const idx = params ? params.findIndex((p) => p === b.identifier || libExports.isAssignmentPattern(p) && p.left === b.identifier) : -1;
    if (idx >= 0) {
      const cb = callbackParamName(fn, idx) ?? ajaxCallbackParamName(fn, idx);
      if (cb) return cb;
      const call = fn.parentPath;
      if (call?.isCallExpression() && call.node.callee === fn.node) {
        const arg = call.node.arguments[idx];
        if (libExports.isIdentifier(arg, { name: "window" })) return "win";
        const n = libExports.isMemberExpression(arg) ? lastName(arg) : null;
        if (readable(n)) return lowerFirst(n);
      }
      const first = params && libExports.isIdentifier(params[0]) ? b.scope.getBinding(params[0].name) : void 0;
      if (first && idx <= 2 && propsOf(first).props.has("exports")) return ["module", "exports", "require"][idx];
    }
    const info2 = propsOf(b);
    if (info2.calledWithNumbersOnly && !info2.props.size) return "require";
    const use2 = usageOf(b);
    if (use2.strong) return use2.strong;
    const role2 = roleOf(info2, b);
    if (role2) return role2;
    if (info2.called && !info2.props.size) return "callback";
    const fk = use2.fieldKey ? keyToName(use2.fieldKey) : null;
    if (fk) return fk;
    if (use2.stringified) return "params";
    if (info2.props.size >= 2 && !info2.index && !info2.called && b.constantViolations.length === 0 && b.referencePaths.every((r) => {
      const q = r.parentPath;
      return !!q && (q.isMemberExpression() && q.node.object === r.node || q.isLogicalExpression() && q.node.left === r.node || q.isIfStatement() && q.node.test === r.node || q.isUnaryExpression({ operator: "!" }));
    })) return "options";
    return "arg" + (idx >= 0 ? idx + 1 : "");
  }
  if (b.path.parentPath?.isCatchClause() || b.path.isCatchClause()) return "err";
  if (kind === "hoisted" || b.path.isFunctionDeclaration()) return functionDeclName(b) ?? fnRoleName(b.path.node) ?? (propsOf(b).calledWithNumbersOnly ? "requireModule" : "fn");
  if (kind === "local") return "fn";
  const info = propsOf(b);
  const use = usageOf(b);
  if (use.strong) return use.strong;
  const values = b.path.isVariableDeclarator() ? assignedValues(b) : [];
  const elem = elementName(values);
  if (elem) return elem;
  const role = roleOf(info, b);
  if (role) return role;
  if (values.some((v) => libExports.isObjectExpression(v) && isRequestOptions(v))) return "requestOptions";
  for (const v of values) {
    const g = nameFromGetter(v) ?? nameFromCrypto(v) ?? fnRoleName(v);
    if (g) return g;
  }
  if (use.fieldKey) {
    const fk = keyToName(use.fieldKey, values.length > 0 && values.every((v) => libExports.isBooleanLiteral(v)));
    if (fk) return fk;
  }
  const objInit = values.length === 1 && libExports.isObjectExpression(values[0]) && values[0].properties.length > 0 ? values[0] : null;
  if (objInit) {
    if (objInit.properties.every((p) => libExports.isObjectMethod(p) || libExports.isObjectProperty(p) && (libExports.isFunctionExpression(p.value) || libExports.isArrowFunctionExpression(p.value)))) return "api";
    if (b.referencePaths.some((r) => {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
      const up = m.parentPath;
      return !!up && (up.isAssignmentExpression() && up.node.left === m.node || up.isUpdateExpression());
    })) return "state";
  }
  let generic = null;
  for (const v of values) {
    const n = nameFromInit(v);
    if (!n) continue;
    if (!GENERIC.has(n)) return n;
    generic ??= n;
  }
  if (generic) return generic;
  if (info.called) return "fn";
  return "val";
}
const inside = (n, block) => !!n && typeof n.start === "number" && typeof n.end === "number" && typeof block.start === "number" && typeof block.end === "number" && n.start >= block.start && n.end <= block.end;
function usable(name, b, freeNames, keptNames) {
  if (RESERVED$1.has(name) || freeNames.has(name)) return false;
  if (b.scope.hasOwnBinding(name)) return false;
  if (b.scope.parent?.getBinding(name)) return false;
  const block = b.scope.block;
  for (const k of keptNames.get(name) ?? []) if (k !== block && inside(k, block)) return false;
  const outer = b.scope.parent?.getBinding(name);
  if (outer) {
    if (outer.referencePaths.some((r) => inside(r.node, block))) return false;
    if (outer.constantViolations.some((v) => inside(v.node, block))) return false;
  }
  const shadowedAt = (sc) => {
    const f = sc.getBinding(name);
    return !!f && f !== outer && f.scope !== b.scope;
  };
  for (const r of b.referencePaths) if (shadowedAt(r.scope)) return false;
  for (const v of b.constantViolations) if (shadowedAt(v.scope)) return false;
  return true;
}
function renameBinding(b, from, to) {
  const fix = (id2, path) => {
    if (id2.name !== from) return;
    const parent = path?.parentPath;
    if (parent?.isObjectProperty() && parent.node.shorthand && parent.node.value === id2) {
      parent.node.shorthand = false;
      parent.node.key = libExports.identifier(from);
    }
    id2.name = to;
  };
  fix(b.identifier, b.path);
  for (const r of b.referencePaths) if (libExports.isIdentifier(r.node)) fix(r.node, r);
  for (const v of b.constantViolations) {
    const ids = v.getBindingIdentifiers?.();
    const got = ids?.[from];
    for (const id2 of Array.isArray(got) ? got : got ? [got] : []) fix(id2, null);
    if (v.isVariableDeclarator() && libExports.isIdentifier(v.node.id)) fix(v.node.id, v);
  }
  const scope = b.scope;
  delete scope.bindings[from];
  scope.bindings[to] = b;
}
function applyReadableNames(ast, opts = {}) {
  observedKeysAt = opts.observedKeys ?? null;
  try {
    return applyReadableNamesNow(ast);
  } finally {
    observedKeysAt = null;
  }
}
function applyReadableNamesNow(ast) {
  if (!someNode(ast, (n) => n.type === "Identifier" && OBF.test(n.name))) return [];
  freshScopes(ast);
  const dynamicFns = /* @__PURE__ */ new Set();
  const evalNames = /* @__PURE__ */ new Map();
  const fnStack = [];
  const freeNames = /* @__PURE__ */ new Set();
  const scopes = [];
  const seenScopes = /* @__PURE__ */ new Set();
  const keptNames = /* @__PURE__ */ new Map();
  traverse$3(ast, {
    Function: { enter(p) {
      fnStack.push(p.node);
    }, exit() {
      fnStack.pop();
    } },
    WithStatement() {
      for (const f of fnStack) dynamicFns.add(f);
    },
    CallExpression(p) {
      if (!isDirectEvalCall(p.node) || p.scope.getBinding("eval")) return;
      const arg = p.node.arguments[0];
      const info = p.node.arguments.length === 1 && libExports.isStringLiteral(arg) ? evalStringInfo(arg.value) : null;
      for (const f of fnStack) {
        if (!info || info.unknown) {
          dynamicFns.add(f);
          continue;
        }
        let set = evalNames.get(f);
        if (!set) evalNames.set(f, set = /* @__PURE__ */ new Set());
        for (const x of info.names) set.add(x);
      }
    },
    Identifier(p) {
      if (p.isReferencedIdentifier() && !p.scope.getBinding(p.node.name)) freeNames.add(p.node.name);
    },
    Scopable(p) {
      if (seenScopes.has(p.scope)) return;
      seenScopes.add(p.scope);
      scopes.push(p.scope);
      for (const name of Object.keys(p.scope.bindings)) {
        if (OBF.test(name)) continue;
        const l = keptNames.get(name);
        if (l) l.push(p.scope.block);
        else keptNames.set(name, [p.scope.block]);
      }
    }
  });
  const out = [];
  for (const scope of scopes) {
    if (scope.path.isProgram()) continue;
    const fnBlock = scope.getFunctionParent()?.block ?? null;
    if (!fnBlock || dynamicFns.has(fnBlock)) continue;
    const pinned = evalNames.get(fnBlock);
    for (const [name, b] of Object.entries(scope.bindings)) {
      if (!OBF.test(name) || b.identifier.name !== name || pinned?.has(name)) continue;
      const base = hintFor(b);
      let candidate = base;
      for (let k = 2; !usable(candidate, b, freeNames, keptNames) || pinned?.has(candidate); k++) candidate = base + (/\d$/.test(base) ? "_" : "") + k;
      const derivedStart = typeof b.identifier.start === "number" ? b.identifier.start : null;
      renameBinding(b, name, candidate);
      out.push({ original: name, renamedTo: candidate, derivedStart });
    }
  }
  return out;
}
function literalValue(n) {
  if (!n) return null;
  if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n)) return { v: n.value };
  if (libExports.isNullLiteral(n)) return { v: null };
  if (libExports.isUnaryExpression(n, { operator: "-" }) && libExports.isNumericLiteral(n.argument)) return { v: -n.argument.value };
  return null;
}
function toNode(v) {
  if (typeof v === "string") return libExports.stringLiteral(v);
  if (typeof v === "boolean") return libExports.booleanLiteral(v);
  if (v === null) return libExports.nullLiteral();
  if (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0)) return libExports.valueToNode(v);
  return null;
}
function unary(op, a) {
  switch (op) {
    case "!":
      return { v: !a };
    case "-":
      return { v: -a };
    case "+":
      return { v: +a };
    case "~":
      return { v: ~a };
    case "typeof":
      return { v: typeof a };
    default:
      return null;
  }
}
function binary(op, a, b) {
  switch (op) {
    case "==":
      return { v: a == b };
    case "!=":
      return { v: a != b };
    case "===":
      return { v: a === b };
    case "!==":
      return { v: a !== b };
    case "<":
      return { v: a < b };
    case "<=":
      return { v: a <= b };
    case ">":
      return { v: a > b };
    case ">=":
      return { v: a >= b };
    case "+":
      return { v: a + b };
    case "-":
      return { v: a - b };
    case "*":
      return { v: a * b };
    case "/":
      return { v: a / b };
    case "%":
      return { v: a % b };
    case "&":
      return { v: a & b };
    case "|":
      return { v: a | b };
    case "^":
      return { v: a ^ b };
    case "<<":
      return { v: a << b };
    case ">>":
      return { v: a >> b };
    case ">>>":
      return { v: a >>> b };
    default:
      return null;
  }
}
function inTestPosition(p) {
  const up = p.parentPath;
  if (!up) return false;
  const un = up.node;
  if ((up.isIfStatement() || up.isConditionalExpression() || up.isWhileStatement() || up.isDoWhileStatement() || up.isForStatement()) && un.test === p.node) return true;
  return up.isUnaryExpression({ operator: "!" });
}
function attached(p) {
  for (let q = p; q && q.parentPath; q = q.parentPath) {
    const c = q.container;
    const cur = Array.isArray(c) ? c[q.key] : c?.[q.key];
    if (cur !== q.node) return false;
  }
  return true;
}
function foldAround(p, gen, onKeepLoc) {
  if (!attached(p)) return null;
  const chain = [];
  for (let q = p.parentPath; q && chain.length < 24 && (q.isUnaryExpression() || q.isBinaryExpression() || q.isLogicalExpression()); q = q.parentPath) {
    chain.push({ start: typeof q.node.start === "number" ? q.node.start : null, text: gen(q.node) });
  }
  let cur = p;
  let depth = 0;
  for (; ; ) {
    const par = cur.parentPath;
    if (!par) break;
    const pn = par.node;
    let next = null;
    if (par.isUnaryExpression() && pn.argument === cur.node) {
      const a = literalValue(pn.argument);
      if (pn.operator === "-" && libExports.isNumericLiteral(pn.argument)) break;
      const r = a ? unary(pn.operator, a.v) : null;
      next = r ? toNode(r.v) : null;
    } else if (par.isBinaryExpression()) {
      const a = literalValue(pn.left);
      const b = literalValue(pn.right);
      const r = a && b ? binary(pn.operator, a.v, b.v) : null;
      next = r ? toNode(r.v) : null;
    } else if (par.isLogicalExpression() && pn.left === cur.node) {
      const a = literalValue(pn.left);
      if (a) {
        const pickLeft = pn.operator === "&&" ? !a.v : pn.operator === "||" ? !!a.v : a.v !== null && a.v !== void 0;
        next = pickLeft ? pn.left : pn.right;
      }
    } else if (par.isLogicalExpression() && pn.right === cur.node) {
      const a = literalValue(pn.left);
      const b = literalValue(pn.right);
      if (a && b) {
        const pickLeft = pn.operator === "&&" ? !a.v : pn.operator === "||" ? !!a.v : a.v !== null && a.v !== void 0;
        next = pickLeft ? pn.left : pn.right;
      } else if (b && inTestPosition(par)) {
        if (pn.operator === "&&" && b.v || pn.operator === "||" && !b.v) next = pn.left;
      }
    }
    if (!next) break;
    depth++;
    if (next.start == null && typeof pn.start === "number") {
      next.start = pn.start;
      next.end = pn.end;
      next.loc = pn.loc;
      if (typeof pn.end === "number") onKeepLoc?.(pn.start, pn.end);
    }
    const [np] = par.replaceWith(next);
    cur = np;
    if (!literalValue(cur.node)) break;
  }
  if (depth === 0) return null;
  const top = chain[Math.min(depth, chain.length) - 1];
  return { start: top ? top.start : null, before: top ? top.text : "", after: gen(cur.node) };
}
const PURE_STRING_METHODS = /* @__PURE__ */ new Set(["split", "slice", "substr", "substring", "join", "concat", "toUpperCase", "toLowerCase", "replace", "charAt", "charCodeAt", "trim", "padStart", "padEnd", "repeat", "indexOf", "lastIndexOf", "reverse", "toString", "toFixed", "at", "startsWith", "endsWith", "includes"]);
const PURE_GLOBAL_FUNCTIONS = /* @__PURE__ */ new Set(["parseInt", "parseFloat", "Number", "String", "Boolean", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "escape", "unescape", "atob", "btoa", "isNaN", "isFinite"]);
const PURE_STATIC = {
  Math: /* @__PURE__ */ new Set(["abs", "ceil", "floor", "round", "max", "min", "pow", "sqrt", "trunc", "sign", "log", "exp"]),
  JSON: /* @__PURE__ */ new Set(["parse", "stringify"]),
  String: /* @__PURE__ */ new Set(["fromCharCode"]),
  Number: /* @__PURE__ */ new Set(["parseInt", "parseFloat"])
};
const PURE_GLOBAL_VALUES = /* @__PURE__ */ new Set(["undefined", "NaN", "Infinity"]);
function describe(n) {
  if (libExports.isIdentifier(n)) return n.name;
  if (libExports.isMemberExpression(n) && !n.computed && libExports.isIdentifier(n.property)) return describe(n.object) + "." + n.property.name;
  if (libExports.isMemberExpression(n)) return describe(n.object) + "[…]";
  if (libExports.isCallExpression(n) || libExports.isNewExpression(n)) return (libExports.isNewExpression(n) ? "new " : "") + describe(n.callee) + "()";
  if (libExports.isThisExpression(n)) return "this";
  return n.type;
}
function valueSourceOf(b, cache = /* @__PURE__ */ new Map()) {
  const hit = cache.get(b);
  if (hit) return hit;
  cache.set(b, { kind: "page", input: b.identifier.name });
  let r;
  if (!b.constant || b.kind === "param" || !b.path.isVariableDeclarator()) r = { kind: "page", input: b.kind === "param" ? "形参 " + b.identifier.name : b.identifier.name };
  else {
    const init = b.path.get("init");
    r = init.node ? exprSource(init, cache) : { kind: "page", input: b.identifier.name };
  }
  cache.set(b, r);
  return r;
}
function exprSource(p, cache) {
  const n = p.node;
  const page = (x) => ({ kind: "page", input: describe(x) });
  const all = (ps) => {
    for (const q of ps) {
      const s = exprSource(q, cache);
      if (s.kind === "page") return s;
    }
    return { kind: "code" };
  };
  if (libExports.isStringLiteral(n) || libExports.isNumericLiteral(n) || libExports.isBooleanLiteral(n) || libExports.isNullLiteral(n) || libExports.isRegExpLiteral(n)) return { kind: "code" };
  if (libExports.isTemplateLiteral(n)) return all(p.get("expressions"));
  if (libExports.isIdentifier(n)) {
    const b = p.scope.getBinding(n.name);
    if (!b) return PURE_GLOBAL_VALUES.has(n.name) ? { kind: "code" } : page(n);
    return valueSourceOf(b, cache);
  }
  if (libExports.isUnaryExpression(n)) return n.operator === "delete" ? page(n) : exprSource(p.get("argument"), cache);
  if (libExports.isBinaryExpression(n) || libExports.isLogicalExpression(n)) return all([p.get("left"), p.get("right")]);
  if (libExports.isConditionalExpression(n)) return all([p.get("test"), p.get("consequent"), p.get("alternate")]);
  if (libExports.isSequenceExpression(n)) return all(p.get("expressions"));
  if (libExports.isParenthesizedExpression(n)) return exprSource(p.get("expression"), cache);
  if (libExports.isArrayExpression(n)) return all(p.get("elements").filter((q) => q.node));
  if (libExports.isObjectExpression(n)) {
    const parts = [];
    for (const q of p.get("properties")) {
      if (!q.isObjectProperty() || q.node.computed && !libExports.isStringLiteral(q.node.key)) return page(n);
      parts.push(q.get("value"));
    }
    return all(parts);
  }
  if (libExports.isMemberExpression(n)) {
    const obj = exprSource(p.get("object"), cache);
    if (obj.kind === "page") return libExports.isIdentifier(n.object) && !p.scope.getBinding(n.object.name) ? page(n) : obj;
    return n.computed ? exprSource(p.get("property"), cache) : { kind: "code" };
  }
  if (libExports.isCallExpression(n)) {
    const callee = n.callee;
    const args = p.get("arguments");
    if (libExports.isIdentifier(callee) && !p.scope.getBinding(callee.name) && PURE_GLOBAL_FUNCTIONS.has(callee.name)) return all(args);
    if (libExports.isMemberExpression(callee) && !callee.computed && libExports.isIdentifier(callee.property)) {
      const m = callee.property.name;
      if (libExports.isIdentifier(callee.object) && !p.scope.getBinding(callee.object.name) && PURE_STATIC[callee.object.name]?.has(m)) return all(args);
      if (PURE_STRING_METHODS.has(m)) return all([p.get("callee.object"), ...args]);
    }
    return page(n);
  }
  return page(n);
}
function generatedName(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  if (/timestamp|nonce|captcha|uuid|guid|traceid|signature|csrf|xsrf/.test(lower)) return true;
  const words = name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).map((w) => w.toLowerCase()).filter(Boolean);
  const GEN = /* @__PURE__ */ new Set(["time", "ts", "t", "stamp", "sign", "sig", "token", "ticket", "session", "sid", "rand", "random", "expire", "expires", "nonce", "salt", "now", "date"]);
  return words.some((w) => GEN.has(w));
}
function looksLikeTime(value) {
  if (/^\d{10}$|^\d{13}$/.test(value)) {
    const ms = value.length === 10 ? Number(value) * 1e3 : Number(value);
    return Math.abs(ms - Date.now()) < 366 * 86400 * 1e3;
  }
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value);
}
const EXCLUDED_RULES = [
  { rule: "string-decoder", reason: "按调用文本静态求值并替换，会扩散到未观测的同文本调用和被遮蔽的同名函数（本视图只换断点核对过的，和证明了是纯函数的：pure-decoder）" },
  { rule: "inline-proxy", reason: "代理函数内联改变调用形态，无法逐位置证明与原调用等价" },
  { rule: "object-mapping", reason: "CLI 的对象映射推断不检查对象是否被改写；本视图只替换证明为只读的对象（object-constant / object-proxy-call）" },
  { rule: "dead-decoder-removal", reason: "CLI 按名字删解码函数，未观测的调用仍需要它；本视图只在解码调用全部换成值、字符串数组与解码函数别处已没有引用时删（dead-decoder）" },
  { rule: "identifier-rename", reason: "按 _0x 形状批量改名属于推测，会破坏与原文的对应（只有线上请求证据支持的变量按 semantic-name 改名，声明处注明原名）；设置里打开「可读名字」时改由 readable-name 按用法起名，原名记在转换报告里" }
];
const MAX_PASSES = 10;
async function buildRestoredView(script, dry, opts = {}) {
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
  const dStarts = new Array(splices.length);
  const deltaAfter = new Array(splices.length);
  {
    let delta = 0;
    splices.forEach((a, i) => {
      dStarts[i] = a.start + delta;
      delta += a.replaced.length - (a.end - a.start);
      deltaAfter[i] = delta;
    });
  }
  const lastSpliceBefore = (d, strict) => {
    let lo = 0, hi = splices.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = lo + hi >> 1;
      if (strict ? dStarts[mid] < d : dStarts[mid] <= d) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  };
  const mapStart = (d) => {
    const i = lastSpliceBefore(d, false);
    if (i < 0) return { offset: d, exact: true };
    const a = splices[i];
    if (d === dStarts[i]) return { offset: a.start, exact: true };
    if (d < dStarts[i] + a.replaced.length) return { offset: a.start, exact: false };
    return { offset: d - deltaAfter[i], exact: true };
  };
  const mapEnd = (d) => {
    const i = lastSpliceBefore(d, true);
    if (i < 0) return d;
    const a = splices[i];
    if (d <= dStarts[i] + a.replaced.length) return a.end;
    return d - deltaAfter[i];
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
  const scopes = trackScopes(ast);
  const verifiedSpans = /* @__PURE__ */ new Set();
  splices.forEach((a, i) => verifiedSpans.add(dStarts[i] + ":" + (dStarts[i] + a.replaced.length)));
  const isVerifiedLiteral = (n) => typeof n.start === "number" && typeof n.end === "number" && verifiedSpans.has(n.start + ":" + n.end);
  const raws = [];
  const unwrapped2 = [];
  let dispatchRejections = [];
  let objectRejections = [];
  const provenObjects = /* @__PURE__ */ new Map();
  const pureDecoders = newPureDecodeState();
  const decodedSpans = [];
  const unwrap2 = (a) => {
    const raw = { rule: "value-sequence", start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced };
    raws.push(raw);
    unwrapped2.push({ raw, node: a.node });
  };
  let noted = raws.length + changes.length;
  const stepDone = (sameNames = false) => {
    const n = raws.length + changes.length;
    if (n !== noted) {
      noted = n;
      if (!sameNames) scopes.changed();
    }
  };
  const usedBefore = declaredAndUsed(ast);
  let passes = 0;
  for (let i = 0; i < MAX_PASSES; i++) {
    const before = raws.length;
    for (const a of inlinePureDecoders(ast, pureDecoders)) {
      raws.push({ rule: a.rule, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
      if (a.range.start !== null && a.range.end !== null) decodedSpans.push(a.range.start, a.range.end);
    }
    stepDone();
    for (const a of inlineArrayConstants(ast)) {
      raws.push({ rule: "array-constant", start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
    }
    stepDone();
    if (verifiedSpans.size) {
      for (const a of inlineDecodedLocals(ast, isVerifiedLiteral)) {
        raws.push({ rule: "decoded-local", start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.name, replaced: a.replaced });
      }
    }
    stepDone();
    foldLiterals(ast, raws);
    staticMembers(ast, raws);
    stepDone(true);
    const objects = inlineReadOnlyObjects(ast);
    for (const a of objects.applied) {
      raws.push({ rule: a.kind, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
    }
    objectRejections = objects.rejected;
    for (const p of objects.proven) {
      if (!objects.applied.some((a) => a.object === p.object)) continue;
      const start = p.objectRange.start === null ? null : mapStart(p.objectRange.start).offset;
      provenObjects.set(p.object + "@" + start, { object: p.object, start, assumptions: p.assumptions });
    }
    for (const a of unwrapValueSequences(ast)) unwrap2(a);
    stepDone();
    radixNumbers(ast, raws);
    stepDone(true);
    plainStrings(ast);
    constantBranches(ast, raws);
    stepDone();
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
    stepDone();
    for (const a of inlineLocalTableDecoders(ast)) {
      raws.push({ rule: a.rule, start: a.range.start, end: a.range.end, inexact: a.range.start === null, derivedText: a.original, replaced: a.replaced });
      if (a.range.start !== null && a.range.end !== null) decodedSpans.push(a.range.start, a.range.end);
    }
    stepDone();
    passes++;
    if (raws.length === before && dispatches.applied.length === 0) break;
  }
  removeUnusedAliases(ast, raws, usedBefore);
  stepDone();
  for (const d of removeDeadDecoders(ast)) {
    for (const x of d.removed) raws.push({ rule: "dead-decoder", start: x.start, end: x.end, inexact: false, derivedText: d.names.join("、"), replaced: x.text + (d.global ? "（在脚本顶层：页面上别的脚本若按名字调用它，以原文为准）" : "") });
  }
  stepDone();
  guardDirectivePrologues(ast);
  const orig = /\beval\b\s*(?:\(|\/[/*])|\\u(?:\{0*(?:65|76|61|6c)\}|00(?:65|76|61|6c))/i.test(source) ? getScriptAst(script).ast : null;
  if (orig) {
    const notes = annotateEvalStrings(orig, own.candidates, opts.evalEvidence ?? []);
    attachEvalAnnotations(ast, notes);
    for (const a of notes) {
      const pos = toLineCol(origLines, a.start);
      changes.push({ kind: "static", rule: "eval-annotation", line: pos.line, column: pos.column, exact: true, original: "eval(" + JSON.stringify(a.code).slice(0, 120) + ")", replaced: "注释里显示 eval 执行的代码：还原 " + a.decoded + " 处" + (a.kept ? "，保留 " + a.kept + " 处" : "") });
    }
  }
  const nameInPage = (n) => {
    const o = typeof n.start === "number" ? mapStart(n.start) : null;
    return o && o.exact ? /^[\p{ID_Start}$_][\p{ID_Continue}$]*/u.exec(source.slice(o.offset, o.offset + 200))?.[0] ?? null : null;
  };
  const heldPairs = new Set(opts.aliasPairs ?? []);
  const pairList = /* @__PURE__ */ new Map();
  const heldPair = (p) => {
    if (!p) return false;
    pairList.set(aliasPairKey(p), p);
    return heldPairs.has(aliasPairKey(p));
  };
  const aliases = { applied: [], rejected: [] };
  const expandAliases = () => {
    const r = inlineNamespaceAlias(ast, implicitGlobalAssignments(ast), (c) => {
      const object = nameInPage(c.object), right = nameInPage(c.target);
      return heldPair(object && right ? { left: object + (libExports.isValidIdentifier(c.key) ? "." + c.key : "[" + JSON.stringify(c.key) + "]"), right } : null);
    });
    aliases.applied.push(...r.applied);
    aliases.rejected = r.rejected;
    if (r.applied.length) scopes.changed();
  };
  expandAliases();
  let apiItems = [];
  let constants = null;
  try {
    constants = detectCryptoConstants(ast);
    apiItems = apiRoleNames(ast, mapStart, constants);
  } catch {
    apiItems = [];
  }
  const locSpans = decodedSpans;
  const keepLoc = (n, from) => {
    if (typeof from.start === "number" && typeof from.end === "number" && n.start == null) {
      n.start = from.start;
      n.end = from.end;
      n.loc = from.loc;
      locSpans.push(from.start, from.end);
    }
    return n;
  };
  const fixedApplied = [];
  const fixedHeld = [];
  const sourceCache = /* @__PURE__ */ new Map();
  const fieldKeysOf = (b) => {
    const out = [];
    for (const r of b.referencePaths) {
      const q = r.parentPath;
      if (q?.isObjectProperty() && q.node.value === r.node) {
        const k = libExports.isIdentifier(q.node.key) && !q.node.computed ? q.node.key.name : libExports.isStringLiteral(q.node.key) ? q.node.key.value : null;
        if (k) out.push(k);
      }
    }
    return out;
  };
  const evidenceNamesAt = /* @__PURE__ */ new Map();
  for (const it of opts.semanticPlan ?? []) {
    const names = [...it.name ? [it.name] : [], ...it.facts.flatMap((x) => [...x.matchAll(/(?:字段|请求头|参数) ([A-Za-z0-9_.-]+)/g)].map((m) => m[1]))];
    if (names.length) evidenceNamesAt.set(it.declStart, names);
  }
  const declaredAt = (has) => (n) => {
    if (n.type !== "Identifier" || typeof n.start !== "number") return false;
    const o = mapStart(n.start);
    return o.exact && has(o.offset);
  };
  const replacedLiterals = [];
  const foldReplaced = () => {
    const recs = [];
    for (const np of replacedLiterals.splice(0)) {
      const rec2 = foldAround(np, (n) => generate(n, { compact: false, comments: false }).code, (a, b) => locSpans.push(a, b));
      if (!rec2) continue;
      const prev = recs.find((x) => x.after === rec2.before);
      if (prev) prev.after = rec2.after;
      else recs.push(rec2);
    }
    for (const rec2 of recs) {
      const o = rec2.start === null ? null : mapStart(rec2.start);
      const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
      changes.push({ kind: "static", rule: "constant-fold", line: pos.line, column: pos.column, exact: !!(o && o.exact), original: rec2.before, replaced: "代入断点读到的定值后化简为 " + rec2.after });
    }
  };
  if (opts.fixedValues && opts.fixedValues.length) {
    const want = /* @__PURE__ */ new Map();
    for (const f of opts.fixedValues) want.set(f.declStart, f);
    if (want.size) {
      traverseWhere(ast, declaredAt((o) => want.has(o)), {
        Scope(q) {
          for (const b of Object.values(q.scope.bindings)) {
            const st = b.identifier.start;
            if (typeof st !== "number") continue;
            const o = mapStart(st);
            const f = o.exact ? want.get(o.offset) : void 0;
            if (!f || !isFixedBinding(b)) continue;
            want.delete(o.offset);
            const src = valueSourceOf(b, sourceCache);
            const evidenceNames = evidenceNamesAt.get(o.offset) ?? [];
            const genName = [b.identifier.name, ...evidenceNames, ...fieldKeysOf(b)].find((x) => generatedName(x));
            const genValue = (f.kind === "string" || f.kind === "number") && looksLikeTime(f.value);
            if (src.kind === "page" && (genName || genValue || f.loads === "differs")) {
              const why = genName || genValue ? "看起来是每次生成的值（" + (genName ? "名字 " + genName : "值像时间") + "），来自 " + src.input + "，不换成值：要拿数据得按来源重新取" : "每次加载页面都不同（来自 " + src.input + "），不换成值：要拿数据得按来源重新取";
              fixedHeld.push({ declStart: o.offset, name: b.identifier.name, why });
              if (b.path.isVariableDeclarator()) libExports.addComment(b.path.node, "trailing", " " + why, true);
              continue;
            }
            if (src.kind === "page" && f.loads !== "stable" && b.path.isVariableDeclarator()) {
              libExports.addComment(b.path.node, "trailing", " 来自页面提供的 " + src.input + "：按断点读到的值直接替换（重新加载页面读到不同的值会撤回）", true);
            }
            let count = 0;
            const literal = () => f.kind === "number" ? libExports.valueToNode(Number(f.value)) : f.kind === "boolean" ? libExports.booleanLiteral(f.value === "true") : libExports.stringLiteral(f.value);
            for (const r of readsAfterDeclaration(b)) {
              const rn = r.node;
              const lit = literal();
              keepLoc(lit, rn);
              const [np] = r.replaceWith(lit);
              if (np) replacedLiterals.push(np);
              count++;
            }
            if (count) fixedApplied.push({ declStart: o.offset, name: b.identifier.name, count });
          }
        }
      });
      foldReplaced();
      for (const a of fixedApplied) {
        const pos = toLineCol(origLines, a.declStart);
        changes.push({ kind: "runtime", rule: "fixed-value", line: pos.line, column: pos.column, exact: true, original: a.name, replaced: "定值（断点时读到），" + a.count + " 处读取换成了值" });
      }
      for (const a of fixedHeld) {
        const pos = toLineCol(origLines, a.declStart);
        changes.push({ kind: "runtime", rule: "fixed-value", line: pos.line, column: pos.column, exact: true, original: a.name, replaced: "没有换成值：" + a.why });
      }
    }
  }
  if (opts.fixedGlobals && opts.fixedGlobals.length) {
    const written = writtenGlobals(ast);
    const want = /* @__PURE__ */ new Map();
    const heldG = [];
    for (const g of opts.fixedGlobals) {
      if (written.has(g.name)) continue;
      const genName = generatedName(g.name);
      const genValue = (g.kind === "string" || g.kind === "number") && looksLikeTime(g.value);
      if (genName || genValue) {
        heldG.push({ name: g.name, why: "看起来是每次生成的值（" + (genName ? "名字 " + g.name : "值像时间") + "），不换成值" });
        continue;
      }
      if (g.loads === "differs" || g.changed) {
        heldG.push({ name: g.name, why: g.changed ? "同一次页面加载里两次读到的值不同，不换成值" : "每次加载页面读到的值不同，不换成值" });
        continue;
      }
      if (g.truncated) continue;
      want.set(g.name, g);
    }
    const appliedG = /* @__PURE__ */ new Map();
    if (want.size) {
      const cache = /* @__PURE__ */ new WeakMap();
      traverseWhere(ast, (n) => n.type === "Identifier" && want.has(n.name), {
        Identifier(p) {
          const g = want.get(p.node.name);
          if (!g || typeof p.node.start !== "number" || !readsFreeGlobal(p, cache)) return;
          const up = p.parentPath;
          if (g.kind === "string" && up?.isMemberExpression() && up.node.computed && up.node.property === p.node && libExports.isValidIdentifier(g.value, false)) {
            up.node.computed = false;
            up.node.property = libExports.identifier(g.value);
          } else {
            if (up?.isObjectProperty() && up.node.shorthand) up.node.shorthand = false;
            const lit = g.kind === "number" ? libExports.valueToNode(Number(g.value)) : g.kind === "boolean" ? libExports.booleanLiteral(g.value === "true") : libExports.stringLiteral(g.value);
            keepLoc(lit, p.node);
            const [np] = p.replaceWith(lit);
            if (np) replacedLiterals.push(np);
          }
          appliedG.set(g.name, (appliedG.get(g.name) ?? 0) + 1);
        }
      });
      foldReplaced();
    }
    if (appliedG.size) {
      const textOf = (names) => {
        const list = names.map((n) => {
          const g = want.get(n);
          const v = g.kind === "string" ? JSON.stringify(g.value.length > 40 ? g.value.slice(0, 40) + "…" : g.value) : g.value;
          return n + " = " + v;
        });
        return list.length > 12 ? list.slice(0, 12).join("、") + " 等 " + list.length + " 个" : list.join("、");
      };
      const onWindow = [...appliedG.keys()].filter((n) => want.get(n).from !== "script");
      const inScripts = [...appliedG.keys()].filter((n) => want.get(n).from === "script");
      const parts = [];
      if (onWindow.length) parts.push("运行时挂在 window 上：" + textOf(onWindow));
      if (inScripts.length) parts.push("别的脚本顶层用 let / const 声明：" + textOf(inScripts));
      const first = ast.program.body[0];
      if (first) libExports.addComment(first, "leading", " 页面全局变量（这个脚本里没有声明，" + parts.join("；") + "）。断点时在页面里读到，读取处已换成值（重新加载页面、或再次断点读到不同的值会撤回）", true);
      for (const [n, count] of appliedG) changes.push({ kind: "runtime", rule: "fixed-value", line: 0, column: -1, exact: false, original: n, replaced: "页面全局变量（断点时读到），" + count + " 处读取换成了值" });
    }
    for (const h of heldG) changes.push({ kind: "runtime", rule: "fixed-value", line: 0, column: -1, exact: false, original: h.name, replaced: "页面全局变量没有换成值：" + h.why });
  }
  if (locSpans.length) staticMembers(ast, raws);
  if (opts.fixedValues?.length || opts.fixedGlobals?.length) scopes.changed();
  stepDone();
  for (const a of unwrapSafeCallees(ast)) unwrap2(a);
  stepDone();
  if (locSpans.length) for (const u of unwrapped2) u.raw.replaced = shortText(u.node);
  const fixedBindings = [];
  traverseWhere(ast, hasOwnScope, {
    Scope(q) {
      for (const b of Object.values(q.scope.bindings)) {
        const st = b.identifier.start;
        if (typeof st !== "number" || b.kind === "param") continue;
        let fixed2 = false;
        try {
          fixed2 = isFixedBinding(b);
        } catch {
          fixed2 = false;
        }
        if (!fixed2) continue;
        const o = mapStart(st);
        if (!o.exact) continue;
        const src = valueSourceOf(b, sourceCache);
        fixedBindings.push(src.kind === "code" ? { declStart: o.offset, source: "code" } : { declStart: o.offset, source: "page", input: src.input });
      }
    }
  });
  const conditionTexts = {};
  walk$1(ast, (n) => {
    if (n.type !== "IfStatement" && n.type !== "ConditionalExpression" && n.type !== "LogicalExpression" && n.type !== "SwitchStatement" && n.type !== "SwitchCase") return;
    const part = libExports.isIfStatement(n) || libExports.isConditionalExpression(n) ? n.test : libExports.isLogicalExpression(n) ? n.left : libExports.isSwitchStatement(n) ? n.discriminant : n.test;
    if (!part || n.start == null || n.end == null) return;
    const s0 = mapStart(n.start);
    if (!s0.exact) return;
    conditionTexts[n.type + ":" + s0.offset + ":" + mapEnd(n.end)] = generate(part, { compact: true }).code;
  });
  let vmRaw = [];
  try {
    vmRaw = detectInterpreters(ast);
  } catch {
    vmRaw = [];
  }
  const semanticRenames = [];
  const plan0 = opts.semanticPlan ?? [];
  const wireAt = new Set(plan0.filter((p) => p.status !== "structural").map((p) => p.declStart));
  const apiAt = new Set(apiItems.map((a) => a.declStart));
  const plan = [
    ...plan0.filter((p) => !(p.status === "structural" && apiAt.has(p.declStart))),
    ...apiItems.filter((a) => !wireAt.has(a.declStart)).map((a) => ({
      declStart: a.declStart,
      original: a.original,
      status: "structural",
      name: a.name,
      facts: a.facts,
      basis: a.digest ? "按代码结构推测" : "按加密库的参数约定",
      ...a.fn && opts.readableNames && saysNothing(a.original) ? { topLevel: true } : {}
    }))
  ].sort((a, b) => a.declStart - b.declStart);
  const semanticRecords = applySemanticNames(ast, plan, mapStart);
  for (const rec2 of semanticRecords) {
    if (rec2.renamedTo) semanticRenames.push({ original: rec2.item.original, renamedTo: rec2.renamedTo, declStart: rec2.item.declStart });
    const pos = toLineCol(origLines, rec2.item.declStart);
    changes.push({
      kind: "static",
      rule: "semantic-name",
      line: pos.line,
      column: pos.column,
      exact: rec2.derivedStart !== null,
      original: rec2.item.original,
      replaced: (rec2.renamedTo ? (rec2.item.status === "structural" ? "按代码结构推测，改名为 " : "改名为 ") + rec2.renamedTo : rec2.item.status === "named" || rec2.item.status === "structural" ? "未改名（" + rec2.reason + "）" : rec2.item.status === "conflict" ? "不改名（多个字段）" : "推测，不改名") + "：" + rec2.item.facts.join("；")
    });
  }
  if (opts.readableNames) {
    const keysByDecl = /* @__PURE__ */ new Map();
    for (const f of opts.observedFields ?? []) {
      let k = keysByDecl.get(f.declStart);
      if (!k) {
        k = /* @__PURE__ */ new Set();
        keysByDecl.set(f.declStart, k);
      }
      k.add(f.field);
    }
    const observedKeys = keysByDecl.size ? (ds) => {
      const o = mapStart(ds);
      return o.exact ? keysByDecl.get(o.offset) : void 0;
    } : void 0;
    if (semanticRecords.some((r) => r.renamedTo)) scopes.changed();
    for (const r of applyReadableNames(ast, { observedKeys })) {
      const o = r.derivedStart === null ? null : mapStart(r.derivedStart);
      if (o && o.exact) semanticRenames.push({ original: r.original, renamedTo: r.renamedTo, declStart: o.offset });
      const pos = o ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
      changes.push({ kind: "static", rule: "readable-name", line: pos.line, column: pos.column, exact: !!o?.exact, original: r.original, replaced: "可读名字（按用法推测）：" + r.renamedTo });
    }
  }
  if (opts.observedFields && opts.observedFields.length) {
    traverse$3.cache?.clear?.();
    const byDecl = /* @__PURE__ */ new Map();
    for (const f of opts.observedFields) {
      const l = byDecl.get(f.declStart) ?? [];
      l.push(f);
      byDecl.set(f.declStart, l);
    }
    const MUTATORS = /* @__PURE__ */ new Set(["assign", "defineProperty", "defineProperties", "deleteProperty", "set", "extend", "merge", "mergeWith", "mixin", "setPrototypeOf", "defaults", "defaultsDeep"]);
    const dynamicCache = /* @__PURE__ */ new WeakMap();
    const hasDynamicCode = (block) => {
      let r = dynamicCache.get(block);
      if (r === void 0) {
        r = false;
        libExports.traverseFast(block, (n) => {
          if (libExports.isWithStatement(n) || libExports.isCallExpression(n) && libExports.isIdentifier(n.callee, { name: "eval" })) r = true;
        });
        dynamicCache.set(block, r);
      }
      return r;
    };
    const usesArguments2 = (fn) => {
      let r = false;
      libExports.traverseFast(fn, (n) => {
        if (libExports.isIdentifier(n, { name: "arguments" })) r = true;
      });
      return r;
    };
    const keyOf2 = (m) => !m.node.computed && libExports.isIdentifier(m.node.property) ? m.node.property.name : m.node.computed && libExports.isStringLiteral(m.node.property) ? m.node.property.value : m.node.computed && libExports.isNumericLiteral(m.node.property) ? String(m.node.property.value) : null;
    const isWriteTarget = (m) => {
      const up = m.parentPath;
      if (!up) return false;
      if (up.isAssignmentExpression() && up.node.left === m.node) return true;
      if (up.isUpdateExpression() || up.isUnaryExpression({ operator: "delete" })) return true;
      if (up.isForXStatement() && up.node.left === m.node) return true;
      if (up.isObjectProperty() && up.node.value === m.node && up.parentPath?.isObjectPattern()) return true;
      if (up.isArrayPattern() || up.isRestElement() || up.isAssignmentPattern() && up.node.left === m.node) return true;
      return false;
    };
    const scanRefs = (b) => {
      const written = /* @__PURE__ */ new Set();
      let anyField = "";
      const reads = /* @__PURE__ */ new Map();
      const kept = /* @__PURE__ */ new Map();
      const aliases2 = [];
      for (const r of b.referencePaths) {
        const m = r.parentPath;
        if (m && (m.isMemberExpression() || m.isOptionalMemberExpression()) && m.node.object === r.node) {
          const key = keyOf2(m);
          if (key === null) {
            if (isWriteTarget(m)) anyField ||= "有动态键写入（" + b.identifier.name + "[…] = …）";
            continue;
          }
          if (isWriteTarget(m)) {
            written.add(key);
            continue;
          }
          const up2 = m.parentPath;
          if ((up2?.isCallExpression() || up2?.isOptionalCallExpression() || up2?.isNewExpression()) && up2.node.callee === m.node) {
            anyField ||= "调用了它自己的方法 " + b.identifier.name + "." + key + "()（方法可经 this 改写字段）";
            continue;
          }
          if (up2?.isTaggedTemplateExpression() && up2.node.tag === m.node) {
            kept.set(key, (kept.get(key) ?? 0) + 1);
            continue;
          }
          if (m.isOptionalMemberExpression()) {
            kept.set(key, (kept.get(key) ?? 0) + 1);
            continue;
          }
          const l = reads.get(key) ?? [];
          l.push(m);
          reads.set(key, l);
          continue;
        }
        const up = r.parentPath;
        if ((up?.isCallExpression() || up?.isNewExpression()) && up.node.arguments.includes(r.node)) {
          const c = up.node.callee;
          const name = libExports.isIdentifier(c) ? c.name : libExports.isMemberExpression(c) && !c.computed && libExports.isIdentifier(c.property) ? c.property.name : libExports.isMemberExpression(c) && libExports.isStringLiteral(c.property) ? c.property.value : "";
          if (MUTATORS.has(name)) anyField ||= "交给了 " + name + "()，可能被改写";
          continue;
        }
        if (up?.isAssignmentExpression() && up.node.right === r.node && !libExports.isIdentifier(up.node.left) || up?.isObjectProperty() && up.node.value === r.node && up.parentPath?.isObjectExpression() || up?.isArrayExpression()) {
          anyField ||= "存进了别的对象或数组，别处可能改写";
          continue;
        }
        if (up?.isVariableDeclarator() && up.node.init === r.node && libExports.isIdentifier(up.node.id)) {
          const ab = up.scope.getBinding(up.node.id.name);
          if (ab) aliases2.push(ab);
          continue;
        }
        if (up?.isAssignmentExpression({ operator: "=" }) && up.node.right === r.node && libExports.isIdentifier(up.node.left)) {
          const ab = up.scope.getBinding(up.node.left.name);
          if (ab) aliases2.push(ab);
          continue;
        }
      }
      return { written, anyField, reads, kept, aliases: aliases2 };
    };
    const literalOf2 = (f) => f.kind === "string" ? libExports.stringLiteral(f.value) : f.kind === "boolean" ? libExports.booleanLiteral(f.value === "true") : libExports.valueToNode(Number(f.value));
    const applied = [];
    const skipped = [];
    const notes = /* @__PURE__ */ new Map();
    traverseWhere(ast, declaredAt((o) => byDecl.has(o)), {
      Scope(q) {
        for (const b of Object.values(q.scope.bindings)) {
          const st = b.identifier.start;
          if (typeof st !== "number") continue;
          const o = mapStart(st);
          const fields = o.exact ? byDecl.get(o.offset) : void 0;
          if (!fields) continue;
          byDecl.delete(o.offset);
          const name = b.identifier.name;
          const skipAll = (reason) => {
            for (const f of fields) skipped.push({ declStart: o.offset, name, field: f.field, reason });
          };
          const fnPath = b.scope.getFunctionParent()?.path;
          if (!fnPath || b.scope.path.isProgram()) {
            skipAll("变量在脚本顶层，别的脚本也能改写");
            continue;
          }
          if (b.constantViolations.length > 0) {
            skipAll("变量被重新赋值");
            continue;
          }
          if (hasDynamicCode(b.scope.block)) {
            skipAll("所在作用域里有 with 或直接 eval");
            continue;
          }
          if (b.kind === "param" && usesArguments2(fnPath.node)) {
            skipAll("所在函数用到 arguments，可能经它换掉或改写这个对象");
            continue;
          }
          const own2 = scanRefs(b);
          let anyField = own2.anyField;
          const written = new Set(own2.written);
          for (const ab of own2.aliases) {
            if (ab === b) continue;
            const ar = scanRefs(ab);
            if (ar.anyField) anyField ||= "经变量 " + ab.identifier.name + "：" + ar.anyField;
            for (const k of ar.written) written.add(k);
            if (ab.scope.path.isProgram() || hasDynamicCode(ab.scope.block)) anyField ||= "赋给了变量 " + ab.identifier.name + "（看不全它的用法）";
          }
          if (anyField) {
            skipAll(anyField);
            continue;
          }
          for (const f of fields) {
            if (written.has(f.field)) {
              skipped.push({ declStart: o.offset, name, field: f.field, reason: "这个字段在代码里被写过" });
              continue;
            }
            if (generatedName(f.field) || (f.kind === "string" || f.kind === "number") && looksLikeTime(f.value)) {
              skipped.push({ declStart: o.offset, name, field: f.field, reason: "看起来是每次生成的值（" + (generatedName(f.field) ? "字段名 " + f.field : "值像时间") + "），要拿数据得按来源重新取" });
              continue;
            }
            const reads = own2.reads.get(f.field) ?? [];
            if (reads.length === 0) continue;
            for (const m of reads) {
              const up = m.parentPath;
              if (f.kind === "string" && up?.isMemberExpression() && up.node.computed && up.node.property === m.node && libExports.isValidIdentifier(f.value, false)) {
                up.node.computed = false;
                up.node.property = libExports.identifier(f.value);
              } else {
                const lit = literalOf2(f);
                keepLoc(lit, m.node);
                const [np] = m.replaceWith(lit);
                if (np) replacedLiterals.push(np);
              }
            }
            applied.push({ declStart: o.offset, name, field: f.field, value: f.value, kind: f.kind, count: reads.length, pauses: f.pauses });
            const body = fnPath.get("body");
            if (body && !Array.isArray(body) && body.isBlockStatement()) {
              const l = notes.get(body.node) ?? [];
              l.push(name + (libExports.isValidIdentifier(f.field, false) ? "." + f.field : "[" + JSON.stringify(f.field) + "]") + " = " + fieldValueText(f.value, f.kind));
              notes.set(body.node, l);
            }
          }
        }
      }
    });
    foldReplaced();
    for (const [body, items] of notes) {
      const text = " 断点读到的值，已直接替换：" + items.join("、") + "（以后读到不同的值会自动撤回）";
      if (body.body.length > 0) libExports.addComment(body.body[0], "leading", text, true);
      else libExports.addComment(body, "inner", text, true);
    }
    for (const a of applied) {
      const pos = toLineCol(origLines, a.declStart);
      changes.push({ kind: "runtime", rule: "observed-constant", line: pos.line, column: pos.column, exact: true, original: a.name + "." + a.field, replaced: "断点读到的值 " + fieldValueText(a.value, a.kind) + "（读到 " + a.pauses + " 次，以后读到不同的值会撤回），" + a.count + " 处读取直接替换" });
    }
    for (const k of skipped) {
      const pos = toLineCol(origLines, k.declStart);
      changes.push({ kind: "runtime", rule: "observed-constant", line: pos.line, column: pos.column, exact: true, original: k.name + "." + k.field, replaced: "不替换：" + k.reason });
    }
  }
  const lineNotes = semanticRecords.map((r) => r.note ?? "");
  const globals = implicitGlobalAssignments(ast);
  if (fixedApplied.length || opts.fixedGlobals?.length) expandAliases();
  const expanded = /* @__PURE__ */ new Map();
  const checkedAliases = /* @__PURE__ */ new Set();
  objectRejections.push(...aliases.rejected);
  for (const alias of aliases.applied) {
    expanded.set(alias.id, [.../* @__PURE__ */ new Set([...expanded.get(alias.id)?.split("、") ?? [], ...alias.reads.map((r) => r.node.name)])].join("、"));
    const checked = [...new Set(alias.reads.flatMap((r) => r.check ? [alias.id.name + "." + r.check.key + " === " + r.node.name] : []))];
    if (checked.length) checkedAliases.add(alias.id);
    addLineNote(alias.init, lineNotes, checked.length ? "全局别名（页面里核对过：" + checked.join("，") + "）" : alias.global ? "全局别名（假定引用不变）" : "局部别名");
    for (const { member, node } of alias.reads) {
      raws.push({ rule: "namespace-alias", start: member.start ?? null, end: member.end ?? null, inexact: false, derivedText: compactCode(member), replaced: node.name });
    }
  }
  const material = inlineFixedMaterial(ast, globals, (c) => {
    const n = nameInPage(c.id);
    return heldPair(n ? materialPair(c, n) : null);
  });
  for (const m of material.applied) {
    if (m.global) addLineNote(m.init, lineNotes, "写死的值，使用的地方直接写出（" + (m.checked ? "页面里核对过，现在还是这个值" : "假定别的脚本不改写它") + "）");
    for (const r of m.reads) raws.push({ rule: "fixed-value", start: r.node.start ?? null, end: r.node.end ?? null, inexact: false, derivedText: r.node.name, replaced: shortText(r.value) });
  }
  for (const h of material.held) {
    const o = typeof h.id.start === "number" ? mapStart(h.id.start) : null;
    const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: "static", rule: "fixed-value", line: pos.line, column: pos.column, exact: !!(o && o.exact), original: h.id.name, replaced: "写死的值没有写到使用的地方：" + h.why });
  }
  if (material.applied.length) scopes.changed();
  for (const g of globals) {
    let text = "隐式全局：" + g.name + " 在本脚本里没有声明，这里的赋值写到全局对象上（原文如此；严格模式下若没有这个全局变量会报错）";
    if (expanded.has(g.id)) {
      text += "。成员读取按 " + expanded.get(g.id) + " 显示，" + (checkedAliases.has(g.id) ? "在页面里核对过两边相等" : "假设全局名称是普通数据属性且其他脚本不改写引用");
    } else addLineNote(g.id, lineNotes, text);
    const o = typeof g.id.start === "number" ? mapStart(g.id.start) : null;
    const pos = o && o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: "static", rule: "implicit-global", line: pos.line, column: pos.column, exact: !!(o && o.exact), original: g.name, replaced: text });
  }
  let anchors = null;
  const nodeAt = (at2) => {
    if (!anchors) {
      const m = anchors = /* @__PURE__ */ new Map();
      walk$1(ast, (n) => {
        if (typeof n.start === "number" && (libExports.isNumericLiteral(n) || libExports.isUnaryExpression(n) || libExports.isArrayExpression(n) || libExports.isStringLiteral(n) || libExports.isIdentifier(n) || libExports.isMemberExpression(n)) && !m.has(n.start)) m.set(n.start, n);
      });
    }
    return anchors.get(at2);
  };
  if (!constants || opts.fixedValues?.length || opts.observedFields?.length || material.applied.length) constants = detectCryptoConstants(ast);
  for (const f of constants) {
    const text = findingNote(f);
    const node = nodeAt(f.anchor);
    if (node) addLineNote(node, lineNotes, text);
    const o = mapStart(f.anchor);
    const pos = o.exact ? toLineCol(origLines, o.offset) : { line: 0, column: -1 };
    changes.push({ kind: "static", rule: "crypto-algorithm", line: pos.line, column: pos.column, exact: o.exact, original: f.algo + " · " + f.part, replaced: text });
  }
  const interpreters = [];
  for (const v of vmRaw) {
    const fo = typeof v.fetch.start === "number" ? mapStart(v.fetch.start) : null;
    if (!fo || !fo.exact) continue;
    const show = (n) => generate(n, { compact: true, comments: false }).code;
    const note = interpreterNote(v, show);
    const anchorOf = (st) => !st ? null : libExports.isSwitchStatement(st) ? st.discriminant : libExports.isIfStatement(st) ? st.test : libExports.isExpressionStatement(st) ? st.expression : libExports.isVariableDeclaration(st) ? st.declarations[st.declarations.length - 1] : libExports.isReturnStatement(st) || libExports.isThrowStatement(st) ? st.argument ?? st : st;
    addLineNote(anchorOf(v.fetch), lineNotes, note);
    const handlers = [];
    for (const h of v.handlers) {
      const hn = handlerNote(h, show);
      const node = h.node;
      const anchor = libExports.isSwitchCase(node) ? node.test ?? anchorOf(node.consequent[0]) : libExports.isFunction(node) ? node.params[0] ?? (libExports.isBlockStatement(node.body) ? anchorOf(node.body.body[0]) : node.body) ?? null : libExports.isBlockStatement(node) ? anchorOf(node.body[0]) : anchorOf(node);
      if (anchor) addLineNote(anchor, lineNotes, hn);
      const hs = typeof h.start === "number" ? mapStart(h.start) : null;
      handlers.push({
        labels: h.labels,
        kind: h.kind,
        detail: h.detail,
        kindText: handlerKindText(h),
        operands: h.operands,
        stateParam: h.stateParam,
        start: hs && hs.exact ? hs.offset : null,
        end: hs && hs.exact && typeof h.end === "number" ? Math.max(hs.offset, mapEnd(h.end)) : null,
        note: hn
      });
    }
    const pos = toLineCol(origLines, fo.offset);
    const fs0 = v.fn && typeof v.fn.start === "number" ? mapStart(v.fn.start) : null;
    interpreters.push({
      dispatch: v.dispatch,
      confidence: v.confidence,
      fnName: v.fnName,
      fn: fs0 && fs0.exact && typeof v.fn.end === "number" ? { start: fs0.offset, end: Math.max(fs0.offset, mapEnd(v.fn.end)) } : null,
      fetch: { offset: fo.offset, lineNumber: pos.line - 1, columnNumber: pos.column },
      pc: v.pc,
      program: v.program,
      opcode: v.opcode,
      stack: v.stack,
      stateBase: v.stateBase,
      programLength: v.programLength,
      streams: v.streams,
      operandHelpers: v.operandHelpers,
      operandVia: v.operandVia,
      handlers,
      histogram: v.histogram,
      kinds: kindCounts(v),
      evidence: v.evidence,
      note,
      family: v.family ?? null,
      calls: v.calls,
      calledBy: v.calledBy,
      outsideCalls: v.outsideCalls,
      unclear: v.unclear,
      inside: v.inside ?? null
    });
    changes.push({ kind: "static", rule: "jsvmp-interpreter", line: pos.line, column: pos.column, exact: true, original: v.evidence[0], replaced: note });
  }
  const hashCands = [];
  for (const c of hashCandidates(ast)) {
    const o = mapStart(c.at);
    if (!o.exact) continue;
    const fn = c.fn ? (() => {
      const s0 = mapStart(c.fn.start);
      return s0.exact ? { start: s0.offset, end: Math.max(s0.offset, mapEnd(c.fn.end)) } : null;
    })() : null;
    if (c.fn && !fn) continue;
    hashCands.push({ label: c.label, algo: c.algo, at: o.offset, fn, expression: c.expression });
    const v = (opts.cryptoVectors ?? []).find((x) => x.at === o.offset && x.label === c.label);
    const node = nodeAt(c.at);
    if (!v || !node) continue;
    const call = c.label + '("abc")';
    const text = v.result === "standard" ? "页面里核对：" + call + " 与标准 " + c.algo + " 相同（" + STANDARD_VECTORS[c.algo].slice(0, 12) + "…），可以用标准库" : v.result === "different" ? "页面里核对：" + call + " = " + (v.got ?? "") + "，与标准 " + c.algo + " 不同——名字是 " + c.algo + "，实际改过或另有处理，不能直接用标准库" : "页面里核对 " + call + " 没做成：" + (v.reason ?? "");
    addLineNote(node, lineNotes, text);
    const pos = toLineCol(origLines, o.offset);
    changes.push({ kind: "runtime", rule: "crypto-algorithm", line: pos.line, column: pos.column, exact: true, original: c.label, replaced: text });
  }
  for (const r of raws) {
    if (r.start === null || r.end === null) {
      changes.push({ kind: "static", rule: r.rule, line: 0, column: -1, exact: false, original: r.derivedText, replaced: r.replaced });
      continue;
    }
    const s = mapStart(r.start);
    const e = Math.max(s.offset, mapEnd(r.end));
    const pos = toLineCol(origLines, s.offset);
    const exact = s.exact && !r.inexact;
    const text = exact ? source.slice(s.offset, e) : r.derivedText;
    changes.push({ kind: "static", rule: r.rule, line: pos.line, column: pos.column, exact, original: r.rule === "dead-decoder" && text.length > 200 ? text.slice(0, 200) + "…" : text, replaced: r.replaced });
  }
  headerKeysAsStrings(ast);
  const generated = generateCodeWithLineOrigins(ast, derived);
  const moved = moveNotesToLineEndMapped(generated.code, lineNotes);
  generated.code = moved.code;
  const gp = generated.positions;
  const posMap = new Int32Array(gp.length);
  let pn = 0;
  for (let i = 0; i < gp.length; i += 2) {
    const o = mapStart(gp[i + 1]);
    if (!o.exact) continue;
    posMap[pn++] = moved.mapOffset(gp[i]);
    posMap[pn++] = o.offset;
  }
  changes.sort((a, b) => a.line - b.line || a.column - b.column || (a.kind === b.kind ? 0 : a.kind === "runtime" ? -1 : 1));
  return {
    code: generated.code,
    lineOrigins: generated.lineOrigins.map((d) => d < 0 ? -1 : mapStart(d).offset),
    posMap: posMap.slice(0, pn),
    posExtend: (() => {
      const out = [];
      for (let i = 0; i < locSpans.length; i += 2) {
        const o = mapStart(locSpans[i]);
        if (o.exact) out.push(o.offset, Math.max(o.offset, mapEnd(locSpans[i + 1])));
      }
      return Int32Array.from(out);
    })(),
    removed: Int32Array.from(raws.flatMap((r) => {
      if (r.rule !== "unused-object" && r.rule !== "dead-decoder" || r.start === null || r.end === null || r.inexact) return [];
      const s = mapStart(r.start);
      return s.exact ? [s.offset, Math.max(s.offset, mapEnd(r.end))] : [];
    })),
    sourceHash,
    scriptId: script.scriptId,
    runtime,
    changes,
    dispatchRejections: dispatchRejections.map((r) => ({ ...r, ...originalLoop(r.loop) })),
    provenObjects: [...provenObjects.values()].map((p) => ({
      object: p.object,
      ...p.start === null ? { line: 0, column: -1 } : toLineCol(origLines, p.start),
      assumptions: p.assumptions
    })),
    objectRejections: objectRejections.map((r) => {
      const objectRange = originalRange(r.objectRange);
      const pos = objectRange.start === null ? { line: 0, column: -1 } : toLineCol(origLines, objectRange.start);
      return { ...r, objectRange, ...pos };
    }),
    excludedRules: opts.readableNames ? EXCLUDED_RULES.filter((r) => r.rule !== "identifier-rename") : EXCLUDED_RULES,
    passes,
    semanticRenames,
    conditionTexts,
    cryptoConstants: apiItems.filter((a) => a.constant).map((a) => ({ declStart: a.declStart, original: a.original, name: a.name })),
    fixedBindings,
    hashCandidates: hashCands,
    aliasPairs: [...pairList.values()],
    interpreters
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
const hasOwnScope = (n) => libExports.isScopable(n) || libExports.isPattern(n);
const compactCode = (node) => generate(node, { compact: true }).code;
function removeUnusedAliases(ast, out, used) {
  freshScopes(ast);
  const dynamicFns = /* @__PURE__ */ new Set();
  const fnStack = [];
  const markDynamic = () => {
    for (const f of fnStack) dynamicFns.add(f);
  };
  const candidates = [];
  const spent = (n) => {
    const made = n.init?.type === "ObjectExpression" ? madeByObfuscator(n.init) : null;
    return made === "random" || made === "proxy" && used.has(n);
  };
  const alias = (n) => n.type === "VariableDeclarator" && n.id.type === "Identifier" && (n.init == null || n.init.type === "Identifier" || spent(n));
  traverseWhere(ast, (n) => alias(n) || n.type === "WithStatement" || isDirectEvalCall(n), {
    Function: {
      enter(path) {
        fnStack.push(path.node);
      },
      exit() {
        fnStack.pop();
      }
    },
    WithStatement() {
      markDynamic();
    },
    // 2026-12-02（weiling）：原来出现 eval 这个名字就不删，(0, eval)("this") 这类间接 eval 也算上了。间接 eval 在全局执行，看不到局部变量；只有直接 eval 算
    CallExpression(path) {
      if (isDirectEvalCall(path.node) && !path.scope.getBinding("eval")) markDynamic();
    },
    VariableDeclarator(path) {
      const id2 = path.node.id;
      const init = path.node.init;
      const decl = path.parentPath;
      if (!libExports.isIdentifier(id2) || !decl?.isVariableDeclaration() || typeof decl.listKey !== "string") return;
      if (!spent(path.node) && (decl.node.kind !== "var" || init != null && !libExports.isIdentifier(init))) return;
      candidates.push(path);
    }
  });
  const removable = (path) => {
    if (!path.node || !path.parentPath?.node) return false;
    const id2 = path.node.id;
    const init = path.node.init;
    const b = path.scope.getBinding(id2.name);
    if (!b || b.path !== path || b.referenced || b.constantViolations.length > 0) return false;
    const object = libExports.isObjectExpression(init);
    if (object ? !["var", "let", "const"].includes(b.kind) : b.kind !== "var") return false;
    const fnScope = object ? b.scope.getFunctionParent() : b.scope;
    if (!fnScope || fnScope.path.isProgram() || !fnScope.path.isFunction()) return false;
    if (dynamicFns.has(fnScope.block)) return false;
    if (libExports.isIdentifier(init)) {
      if (init.name === id2.name || init.name === "arguments") return false;
      const src = path.scope.getBinding(init.name);
      if (!src || !(src.kind === "var" || src.kind === "hoisted" || src.kind === "param")) return false;
    }
    return true;
  };
  const byPath = new Set(candidates);
  const queue = candidates.filter(removable);
  const done = /* @__PURE__ */ new Set();
  while (queue.length) {
    const path = queue.shift();
    if (done.has(path) || path.findParent((x) => done.has(x)) || !removable(path)) continue;
    done.add(path);
    const init = path.node.init;
    const reads = [];
    if (libExports.isIdentifier(init)) reads.push(path.scope.getBinding(init.name));
    else if (init) path.get("init").traverse({ ReferencedIdentifier(q) {
      const b = q.scope.getBinding(q.node.name);
      if (b && !b.path.findParent((x) => x === path)) reads.push(b);
    } });
    record(path, init && !libExports.isIdentifier(init) ? "unused-object" : "unused-alias", "（删除：" + path.node.id.name + " 已没有引用）", out);
    path.remove();
    for (const src of reads) {
      if (!src || !(src.references > 0)) continue;
      src.dereference();
      if (!src.referenced && byPath.has(src.path)) queue.push(src.path);
    }
  }
}
function declaredAndUsed(ast) {
  const out = /* @__PURE__ */ new WeakSet();
  freshScopes(ast);
  traverseWhere(ast, (n) => n.type === "VariableDeclarator" && n.id.type === "Identifier" && (n.init?.type === "ObjectExpression" || n.init?.type === "Identifier"), {
    VariableDeclarator(p) {
      if (libExports.isIdentifier(p.node.id) && p.scope.getBinding(p.node.id.name)?.referenced) out.add(p.node);
    }
  });
  return out;
}
function madeByObfuscator(o) {
  let proxy = false, random = o.properties.length > 0, odd = 0;
  for (const p of o.properties) {
    if (!libExports.isObjectProperty(p) || p.computed) return null;
    const key = libExports.isIdentifier(p.key) ? p.key.name : libExports.isStringLiteral(p.key) ? p.key.value : null;
    if (key === null || key === "__proto__") return null;
    if (libExports.isFunctionExpression(p.value) || libExports.isArrowFunctionExpression(p.value)) {
      const body = p.value.body;
      if (libExports.isBlockStatement(body) ? body.body.length === 1 && libExports.isReturnStatement(body.body[0]) : true) proxy = true;
    } else if (!literalOnly(p.value)) return null;
    if (!/^(?:[A-Za-z]{5}|_0x[0-9a-f]+)$/.test(key)) random = false;
    if (/^_0x|^.+[A-Z]/.test(key)) odd++;
  }
  return random && odd * 2 >= o.properties.length ? "random" : proxy ? "proxy" : null;
}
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
  const empty2 = (n) => n.type === "ArrayExpression" && n.elements.length === 0 || n.type === "ObjectExpression" && n.properties.length === 0;
  const tail = (n) => n.type === "BinaryExpression" && n.operator === "+" && n.left.type === "BinaryExpression" && n.left.operator === "+" && literalOnly(n.right) && literalOnly(n.left.right);
  const foldable = (n) => n.type === "BinaryExpression" ? literalOnly(n) || tail(n) : n.type === "UnaryExpression" && n.operator === "!" && (empty2(n.argument) || literalOnly(n.argument) || n.argument.type === "UnaryExpression" && empty2(n.argument.argument));
  const visitor = {
    noScope: true,
    BinaryExpression: {
      enter(path) {
        const v = evalLiteral(path);
        if (!v.ok) return;
        const next = literalNode(v.value);
        if (!next) return;
        record(path, "fold-literals", compactCode(next), out);
        path.replaceWith(next);
        path.skip();
      },
      // 里面的先折好
      exit(path) {
        const n = path.node, l = n.left;
        if (n.operator !== "+" || !libExports.isStringLiteral(n.right) || !libExports.isBinaryExpression(l, { operator: "+" }) || !libExports.isStringLiteral(l.right) || libExports.isPrivateName(l.left)) return;
        const text = libExports.stringLiteral(l.right.value + n.right.value);
        text.start = l.right.start;
        text.end = n.right.end;
        text.loc = l.right.loc;
        const next = libExports.binaryExpression("+", l.left, text);
        next.start = n.start;
        next.end = n.end;
        next.loc = n.loc;
        record(path, "fold-literals", compactCode(next), out);
        path.replaceWith(next);
        path.skip();
      }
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
  };
  traverseWhere(ast, foldable, visitor);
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
function headerKeysAsStrings(ast) {
  const isHeaders = (o) => libExports.isIdentifier(o, { name: "headers" }) || libExports.isMemberExpression(o) && (!o.computed && libExports.isIdentifier(o.property, { name: "headers" }) || o.computed && libExports.isStringLiteral(o.property, { value: "headers" }));
  const callees = /* @__PURE__ */ new Set();
  walk$1(ast.program, (n) => {
    if (n.type === "CallExpression" || n.type === "NewExpression" || n.type === "OptionalCallExpression") callees.add(n.callee);
  });
  const asString = (id2) => {
    const s = libExports.stringLiteral(id2.name);
    s.start = id2.start;
    s.end = id2.end;
    s.loc = id2.loc;
    return s;
  };
  walk$1(ast.program, (n) => {
    if ((n.type === "MemberExpression" || n.type === "OptionalMemberExpression") && !n.computed && libExports.isIdentifier(n.property) && !callees.has(n) && isHeaders(n.object)) {
      n.property = asString(n.property);
      n.computed = true;
    } else if (n.type === "ObjectProperty" && !n.computed && (libExports.isIdentifier(n.key, { name: "headers" }) || libExports.isStringLiteral(n.key, { value: "headers" })) && libExports.isObjectExpression(n.value)) {
      for (const p of n.value.properties) {
        if (!libExports.isObjectProperty(p) || p.computed || !libExports.isIdentifier(p.key)) continue;
        p.key = asString(p.key);
        p.shorthand = false;
      }
    }
  });
}
function staticMembers(ast, out) {
  const plain = (n) => n.computed && libExports.isStringLiteral(n.property) && VALID_IDENT.test(n.property.value) && !RESERVED.has(n.property.value);
  traverseWhere(ast, (n) => n.type === "MemberExpression" && plain(n), {
    noScope: true,
    MemberExpression(path) {
      const prop = path.node.property;
      if (!plain(path.node) || !libExports.isStringLiteral(prop)) return;
      const next = libExports.memberExpression(path.node.object, libExports.identifier(prop.value), false);
      record(path, "static-member", compactCode(next), out);
      path.node.computed = false;
      path.node.property = libExports.identifier(prop.value);
    }
  });
}
function plainStrings(ast) {
  walk$1(ast.program, (n) => {
    if (n.type !== "StringLiteral") return;
    const raw = n.extra?.raw;
    if (!raw || !/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\})/.test(raw)) return;
    if (/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\ufeff]/.test(String(n.value))) return;
    delete n.extra;
  });
}
function radixNumbers(ast, out) {
  const radix = (n) => {
    const raw = n.extra?.raw;
    return !!raw && /^0[xXoObB]/.test(raw);
  };
  traverseWhere(ast, (n) => n.type === "NumericLiteral" && radix(n), {
    noScope: true,
    NumericLiteral(path) {
      if (!radix(path.node)) return;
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
  walk$1(ast.program, (n) => {
    if (libExports.isFunction(n) && libExports.isBlockStatement(n.body)) guard(n.body.body);
  });
}
const declareOnly = (names) => libExports.variableDeclaration("var", names.map((n) => libExports.variableDeclarator(libExports.identifier(n))));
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
function hoistedNeeded(path, dropped, gone, dynamic) {
  if (!dropped) return [];
  const vars = /* @__PURE__ */ new Set(), fns = /* @__PURE__ */ new Set();
  const look = (n) => {
    if (libExports.isFunctionDeclaration(n)) {
      if (n.id) fns.add(n.id.name);
      return;
    }
    if (libExports.isFunction(n) || libExports.isClass(n)) return;
    if (libExports.isVariableDeclaration(n) && n.kind === "var") for (const k of Object.keys(libExports.getBindingIdentifiers(n))) vars.add(k);
    for (const key of libExports.VISITOR_KEYS[n.type] ?? []) for (const c of Array.isArray(n[key]) ? n[key] : [n[key]]) if (c) look(c);
  };
  look(dropped);
  if (!vars.size && !fns.size) return [];
  const home = path.scope.getFunctionParent() ?? path.scope.getProgramParent();
  const seen = dynamic || home.path.isProgram();
  if (fns.size) {
    if (seen) return null;
    let used = false;
    const find = (n) => {
      if (used || n === dropped || gone.has(n)) return;
      if (n.type === "Identifier" && fns.has(n.name)) {
        used = true;
        return;
      }
      for (const key of libExports.VISITOR_KEYS[n.type] ?? []) for (const c of Array.isArray(n[key]) ? n[key] : [n[key]]) if (c) find(c);
    };
    find(home.block);
    if (used) return null;
  }
  const outside = (p) => !p.findParent((q) => q.node === dropped || gone.has(q.node)) && p.node !== dropped;
  const keep = [];
  for (const name of vars) {
    const b = home.getOwnBinding(name);
    if (!b) return null;
    if (b.kind === "param" || outside(b.path) || b.constantViolations.some((v) => v.isVariableDeclarator() && outside(v))) continue;
    if (seen || b.referencePaths.some(outside) || b.constantViolations.some(outside)) keep.push(name);
  }
  return keep;
}
function keptStatements(path, kept, freed) {
  if (!libExports.isBlockStatement(kept) || kept.directives.length) return [kept];
  const names = [];
  for (const s of kept.body) {
    if (libExports.isFunctionDeclaration(s)) return [kept];
    if (libExports.isClassDeclaration(s) || libExports.isVariableDeclaration(s) && s.kind !== "var") names.push(...Object.keys(libExports.getBindingIdentifiers(s)));
  }
  if (names.length) {
    if (!path.parentPath?.isBlockStatement()) return [kept];
    const program = path.scope.getProgramParent();
    const had = freed.get(path.parent) ?? /* @__PURE__ */ new Set();
    if (names.some((n) => had.has(n) || path.scope.getBinding(n) || n in program.globals)) return [kept];
    freed.set(path.parent, /* @__PURE__ */ new Set([...had, ...names]));
  }
  return kept.body;
}
function constantBranches(ast, out) {
  let withPresent = false, evalPresent = false;
  const gone = /* @__PURE__ */ new Set();
  const freed = /* @__PURE__ */ new WeakMap();
  const fixedTest = (n) => {
    if (n.type === "WithStatement") withPresent = true;
    if (isDirectEvalCall(n)) evalPresent = true;
    return (n.type === "IfStatement" || n.type === "ConditionalExpression" || n.type === "WhileStatement") && literalOnly(n.test);
  };
  const visitor = {
    IfStatement(path) {
      const truth = literalTruth(path.get("test"));
      if (truth === void 0) return;
      const kept = truth ? path.node.consequent : path.node.alternate;
      const dropped = truth ? path.node.alternate : path.node.consequent;
      const vars = hoistedNeeded(path, dropped, gone, withPresent || evalPresent);
      if (!vars) return;
      if (kept && !libExports.isBlockStatement(kept) && libExports.isDeclaration(kept)) return;
      record(path, "constant-branch", kept ? compactCode(kept) : "（删除）", out);
      if (dropped) gone.add(dropped);
      const next = [...vars.length ? [declareOnly(vars)] : [], ...kept ? path.inList ? keptStatements(path, kept, freed) : [kept] : []];
      if (next.length === 0) path.remove();
      else if (next.length === 1) path.replaceWith(next[0]);
      else if (path.inList) path.replaceWithMultiple(next);
      else path.replaceWith(libExports.blockStatement(next));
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
      if (literalTruth(path.get("test")) !== false) return;
      const vars = hoistedNeeded(path, path.node.body, gone, withPresent || evalPresent);
      if (!vars) return;
      record(path, "constant-branch", "（删除）", out);
      gone.add(path.node.body);
      if (vars.length) path.replaceWith(declareOnly(vars));
      else path.remove();
    }
  };
  if (!someNode(ast, fixedTest)) return;
  freshScopes(ast);
  traverseWhere(ast, fixedTest, visitor);
}
function buildRestoredViewFromParams(params) {
  return buildRestoredView(params.script, params.dryRunResult ?? null, {
    evalEvidence: Array.isArray(params.evalEvidence) ? params.evalEvidence : [],
    semanticPlan: Array.isArray(params.semanticPlan) ? params.semanticPlan : [],
    fixedValues: Array.isArray(params.fixedValues) ? params.fixedValues : [],
    fixedGlobals: Array.isArray(params.fixedGlobals) ? params.fixedGlobals : [],
    readableNames: params.readableNames === true,
    observedFields: Array.isArray(params.observedFields) ? params.observedFields : [],
    cryptoVectors: Array.isArray(params.cryptoVectors) ? params.cryptoVectors : [],
    aliasPairs: Array.isArray(params.aliasPairs) ? params.aliasPairs : []
  });
}
const formatWorkerUrl = "/assets/format.worker-CizyEbdF.js";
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
function evalInFreshFrame(code, timeoutMs = 2e4, later = false) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    frame.srcdoc = '<!doctype html><meta charset="utf-8"><script>window.addEventListener("message",function(e){var d=e.data||{};var r;try{r={ok:true,value:(0,eval)(d.code)};}catch(err){r={ok:false,error:String(err&&err.message||err)};}e.source.postMessage({nonce:d.nonce,r:r},"*");});<\/script>';
    let timer = 0;
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      frame.remove();
    };
    const onMsg = (e) => {
      if (e.source !== frame.contentWindow || !e.data || e.data.nonce !== nonce) return;
      if (later && !e.data.late && e.data.r && e.data.r.ok) return;
      cleanup();
      if (e.data.r && e.data.r.ok) resolve(e.data.r.value);
      else reject(new Error(e.data.r ? e.data.r.error : "沙箱没有返回结果"));
    };
    timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("沙箱执行超时（" + timeoutMs / 1e3 + " 秒）"));
    }, timeoutMs);
    window.addEventListener("message", onMsg);
    if (later) {
      const post = "(function (r) { parent.postMessage({ nonce: " + JSON.stringify(nonce) + ', late: true, r: r }, "*"); })';
      code = "(function (post) { Promise.resolve(" + code + ").then(function (v) { post({ ok: true, value: v }); }, function (e) { post({ ok: false, error: String(e && e.message || e) }); }); })(" + post + ")";
    }
    frame.onload = () => frame.contentWindow?.postMessage({ nonce, code }, "*");
    document.body.appendChild(frame);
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
      port.postMessage({ result: { code: formatted.code, lineOrigins: formatted.lineOrigins, posMap: formatted.positions, hl: chunkStates(formatted.code) } });
    } else if (method === "restore-view") {
      const view = await buildRestoredViewFromParams(params);
      port.postMessage({ result: { ...view, hl: chunkStates(view.code) } });
    } else if (method === "sandbox-decode") {
      const t0 = performance.now();
      const raw = await evalInFreshFrame(String(params.code));
      const parsed = typeof raw === "string" ? JSON.parse(raw) : null;
      const values = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.values) ? parsed.values : null;
      if (!values) throw new Error("沙箱没有返回结果数组");
      const extra = parsed && !Array.isArray(parsed) ? { state: typeof parsed.state === "string" ? parsed.state : null, hashes: typeof parsed.hashes === "string" ? parsed.hashes : null, orderDependent: Number(parsed.orderDependent) || 0 } : {};
      port.postMessage({ result: { values, ms: Math.round(performance.now() - t0), ...extra } });
    } else if (method === "export-run") {
      const raw = await evalInFreshFrame(String(params.code), params.later ? 8e3 : void 0, params.later === true);
      port.postMessage({ result: typeof raw === "string" ? JSON.parse(raw) : null });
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
void fetch(formatWorkerUrl).then((r) => r.text()).then((code) => {
  const fw = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), { name: "ob-recover-format" });
  fw.addEventListener("error", (e) => {
    console.warn("[OB-Recover] 格式化 Worker 出错：", e.message);
  });
  const ch = new MessageChannel();
  fw.postMessage({ port: ch.port1 }, [ch.port1]);
  window.parent.postMessage({ type: "sandbox-format-port" }, "*", [ch.port2]);
}).catch((err) => {
  console.warn("[OB-Recover] 格式化 Worker 开不了：", err && err.message ? err.message : err);
});
