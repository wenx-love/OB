// S: independent reference for the proxy functions in the qccqcc object map.
//
// Usage: node scripts/p47-s-proxy-reference.mjs
//
// This script imports no OB-Recover code. It reads the archived source bytes,
// uses Babel only to locate/slice the object literal, and uses node:vm to:
//   - initialize the archived decoder so computed member keys can be resolved;
//   - compare each supported proxy function with its inline expression on
//     representative arguments;
//   - compare literal-argument call sites, when all arguments are literals.
//
// The object map is `_0x27a7e9` in the qccqcc archive. Positions use the CDP
// convention used by the workplan: lineNumber and columnNumber are 0 based.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';
import generateModule from '@babel/generator';

const traverse = traverseModule.default || traverseModule;
const generate = generateModule.default || generateModule;
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT_REL = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const SCRIPT = ROOT + SCRIPT_REL;
const OUT_REL = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/reference/proxy-functions.json';
const OUT = ROOT + OUT_REL;
const source = readFileSync(SCRIPT, 'utf8');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
const ast = parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
const body = ast.program.body;

const functionDecl = (name) => body.find((n) => n.type === 'FunctionDeclaration' && n.id?.name === name);
const odfVar = body.find((n) => n.type === 'VariableDeclaration' && n.declarations.some((d) => d.id?.name === '_0xodf'));
const decoder = functionDecl('_0x374d');
const provider = functionDecl('_0x3a3a');
const rotation = body.find((n) => n.type === 'ExpressionStatement' && n.start >= provider.end && source.slice(n.start, n.end).includes('_0x374d'));
if (!odfVar || !decoder || !provider || !rotation) throw new Error('could not locate _0xodf/_0x374d/_0x3a3a/rotation');

// Initialize the archived string decoder independently (same method as H1, but
// this script only needs decoder results for computed member-key expressions).
const rotationAst = parse(source.slice(rotation.start, rotation.end), { sourceType: 'script' });
const sandbox = vm.createContext({ window: {} });
const extracted = [odfVar, decoder, provider].map((n) => source.slice(n.start, n.end)).join('\n');
const executable = extracted + '\n' + generate(rotationAst).code + '\n;globalThis.__decode = _0x374d;';
new vm.Script(executable, { filename: 'qccqcc-s-decoder.js' }).runInContext(sandbox);
const decode = sandbox.__decode;
if (typeof decode !== 'function') throw new Error('archived decoder did not initialize');

function literalValue(node) {
  if (t.isStringLiteral(node)) return node.value;
  if (t.isNumericLiteral(node)) return node.value;
  if (t.isBooleanLiteral(node)) return node.value;
  if (t.isNullLiteral(node)) return null;
  if (t.isUnaryExpression(node, { operator: '-' }) && t.isNumericLiteral(node.argument)) return -node.argument.value;
  return undefined;
}

function decoderKey(node) {
  if (t.isStringLiteral(node)) return node.value;
  if (!t.isCallExpression(node) || !t.isIdentifier(node.callee) || node.arguments.some((a) => t.isSpreadElement(a))) return null;
  const values = node.arguments.map(literalValue);
  if (values.some((v) => v === undefined)) return null;
  try {
    const value = decode(...values);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function memberKeyFromMemberExpression(node) {
  if (t.isIdentifier(node.property) && !node.computed) return node.property.name;
  if (t.isStringLiteral(node.property)) return node.property.value;
  if (node.computed) return decoderKey(node.property);
  return null;
}

function keyOfProperty(node) {
  return t.isIdentifier(node.key) ? node.key.name : t.isStringLiteral(node.key) ? node.key.value : null;
}

const obj = (() => {
  let found = null;
  traverse(ast, {
    VariableDeclarator(p) {
      if (!found && p.node.id?.name === '_0x27a7e9' && t.isObjectExpression(p.node.init)) found = p.node.init;
    },
  });
  return found;
})();
if (!obj) throw new Error('_0x27a7e9 object literal not found');

const COMPARISON = new Set(['<', '>', '<=', '>=', '==', '!=', '===', '!==', 'in', 'instanceof']);
const LOGICAL = new Set(['&&', '||', '??']);
const BINARY = new Set(['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>']);

function classify(value) {
  if (!t.isFunctionExpression(value)) return { kind: 'other', reason: 'not a function member' };
  const params = value.params.map((p) => (t.isIdentifier(p) ? p.name : null));
  if (params.some((p) => !p)) return { kind: 'other', reason: 'parameter is not a plain identifier' };
  const statements = value.body.body;
  if (statements.length !== 1 || !t.isReturnStatement(statements[0]) || !statements[0].argument) {
    return { kind: 'other', reason: 'function body is not one return expression' };
  }
  const expr = statements[0].argument;
  const used = new Map();
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (t.isIdentifier(n) && params.includes(n.name)) used.set(n.name, (used.get(n.name) ?? 0) + 1);
    for (const key of t.VISITOR_KEYS[n.type] ?? []) {
      const v = n[key];
      if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v.type === 'string') visit(v);
    }
  };
  visit(expr);
  const bodyMeta = {
    params,
    expressionSource: source.slice(expr.start, expr.end),
    usesThis: expr.type === 'ThisExpression',
    usesArguments: false,
    spread: expr.type === 'SpreadElement' || (expr.arguments ?? []).some((a) => t.isSpreadElement(a)),
    parameterUses: params.map((p) => used.get(p) ?? 0),
  };
  const paramsInOrder = params.every((p, i) => used.get(p) === 1) && [...used.keys()].length === params.length;
  if (!paramsInOrder) return { kind: 'other', reason: 'parameters are not each used exactly once', ...bodyMeta };
  if (t.isLogicalExpression(expr)) {
    const left = t.isIdentifier(expr.left) ? expr.left.name : null;
    const right = t.isIdentifier(expr.right) ? expr.right.name : null;
    if (left === params[0] && right === params[1] && LOGICAL.has(expr.operator)) {
      return { kind: 'logical', operator: expr.operator, ...bodyMeta };
    }
    return { kind: 'other', reason: 'logical operands are not the two parameters in order', ...bodyMeta };
  }
  if (t.isBinaryExpression(expr)) {
    const left = t.isIdentifier(expr.left) ? expr.left.name : null;
    const right = t.isIdentifier(expr.right) ? expr.right.name : null;
    if (left === params[0] && right === params[1]) {
      if (COMPARISON.has(expr.operator)) return { kind: 'comparison', operator: expr.operator, ...bodyMeta };
      if (BINARY.has(expr.operator)) return { kind: 'binary', operator: expr.operator, ...bodyMeta };
    }
    return { kind: 'other', reason: 'binary operands are not the two parameters in order', ...bodyMeta };
  }
  if (t.isCallExpression(expr) && t.isIdentifier(expr.callee) && expr.callee.name === params[0]) {
    const args = expr.arguments;
    if (args.some((a) => t.isSpreadElement(a))) return { kind: 'other', reason: 'call uses spread arguments', ...bodyMeta };
    const argNames = args.map((a) => (t.isIdentifier(a) ? a.name : null));
    if (args.length !== params.length - 1 || argNames.some((n, i) => n !== params[i + 1])) {
      return { kind: 'other', reason: 'call arguments are not the remaining parameters in order', ...bodyMeta };
    }
    return { kind: 'call', ...bodyMeta };
  }
  return { kind: 'other', reason: 'return expression is not a supported binary/logical/call form', ...bodyMeta };
}

const functionMembers = [];
const nonFunctionMembers = [];
for (const property of obj.properties) {
  const name = keyOfProperty(property);
  if (!name) continue;
  const info = {
    name,
    memberStart: property.start,
    memberEnd: property.end,
    valueType: property.value.type,
    valueSource: source.slice(property.value.start, property.value.end),
  };
  if (t.isFunctionExpression(property.value)) {
    const cls = classify(property.value);
    functionMembers.push({
      ...info,
      kind: cls.kind,
      categoryLabel: { binary: '二元运算', comparison: '比较', logical: '逻辑运算', call: '把第一个参数当函数调用', other: '其他' }[cls.kind],
      reason: cls.reason ?? null,
      operator: cls.operator ?? null,
      params: cls.params ?? null,
      parameterUses: cls.parameterUses ?? null,
      expressionSource: cls.expressionSource ?? null,
      usesThis: cls.usesThis ?? false,
      usesArguments: cls.usesArguments ?? false,
      spread: cls.spread ?? false,
      calls: [],
    });
  } else {
    nonFunctionMembers.push({ name, ...info });
  }
}
const memberByName = new Map(functionMembers.map((m) => [m.name, m]));

const calls = [];
const unresolvedCalls = [];
traverse(ast, {
  CallExpression(p) {
    const callee = p.node.callee;
    if (!t.isMemberExpression(callee) || !t.isIdentifier(callee.object, { name: '_0x27a7e9' })) return;
    const name = memberKeyFromMemberExpression(callee);
    if (!name) {
      unresolvedCalls.push({
        reason: 'member key expression is not a literal or a resolvable decoder call',
        lineNumber: (p.node.loc?.start.line ?? 1) - 1,
        columnNumber: p.node.loc?.start.column ?? 0,
        callText: source.slice(p.node.start, p.node.end),
      });
      return;
    }
    const member = memberByName.get(name);
    if (!member) {
      const extra = memberByName.get(name);
      if (!extra) return;
    }
    const args = p.node.arguments;
    const argSource = args.map((a) => source.slice(a.start, a.end));
    const spread = args.some((a) => t.isSpreadElement(a));
    let expected = null;
    let expectedReason = null;
    if (member.kind === 'call' && member.params && args.length === member.params.length && !spread) {
      // The proxy body does `p0(...)`, a bare call. If the actual first
      // argument is a member expression or eval, a direct inline would change
      // `this` or turn indirect eval into direct eval; preserve that shape.
      const first = args[0];
      const head = t.isIdentifier(first, { name: 'eval' }) || t.isMemberExpression(first) || t.isOptionalMemberExpression(first)
        ? `(0, ${argSource[0]})`
        : argSource[0];
      expected = `${head}(${argSource.slice(1).join(', ')})`;
    } else if ((member.kind === 'binary' || member.kind === 'comparison' || member.kind === 'logical') && member.params && args.length === 2 && !spread) {
      expected = `(${argSource[0]} ${member.operator} ${argSource[1]})`;
    } else if (spread) {
      expectedReason = 'spread argument';
    } else if (member.params && args.length !== member.params.length) {
      expectedReason = `argument count ${args.length} != parameter count ${member.params.length}`;
    } else {
      expectedReason = member.reason ?? 'unsupported function shape';
    }
    const literalValues = args.map(literalValue);
    let literalCheck = { status: 'not-all-literals' };
    if (expected && literalValues.every((v) => v !== undefined)) {
      try {
        const ctx = {};
        member.params.forEach((p, i) => { ctx[p] = literalValues[i]; });
        const original = vm.runInNewContext(`(${member.valueSource})`, ctx);
        const inline = vm.runInNewContext(member.expressionSource ?? 'undefined', ctx);
        const originalValue = original(...literalValues);
        const same = Object.is(originalValue, inline) || JSON.stringify(originalValue) === JSON.stringify(inline);
        literalCheck = { status: same ? 'match' : 'mismatch', original: originalValue, inline };
      } catch (e) {
        literalCheck = { status: 'error', message: String(e && e.message ? e.message : e) };
      }
    }
    const call = {
      member: member.name,
      lineNumber: (p.node.loc?.start.line ?? 1) - 1,
      columnNumber: p.node.loc?.start.column ?? 0,
      callText: source.slice(p.node.start, p.node.end),
      calleeText: source.slice(callee.start, callee.end),
      args: argSource,
      spread,
      expected,
      expectedReason,
      literalCheck,
    };
    member.calls.push(call);
    calls.push(call);
  },
});

function stable(value) {
  if (value === undefined) return { type: 'undefined' };
  if (typeof value === 'number') return { type: 'number', value: Number.isNaN(value) ? 'NaN' : value };
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) return { type: typeof value, value };
  return { type: typeof value, value: String(value) };
}

const semanticChecks = [];
for (const member of functionMembers) {
  if (!['binary', 'comparison', 'logical', 'call'].includes(member.kind) || !member.params || !member.expressionSource) continue;
  const samples = member.kind === 'call'
    ? [
        [(x) => x * 2, 3],
        [(x, y) => x + y, 4],
      ]
    : member.kind === 'logical'
      ? [[1, 2], [0, 2], [1, 0]]
      : member.kind === 'comparison'
        ? [[5, 3], [3, 5], ['a', 'b']]
        : [[5, 3], [-1, 2], [0, 0]];
  const mismatches = [];
  for (const sample of samples) {
    try {
      const ctx = {};
      member.params.forEach((p, i) => { ctx[p] = sample[i]; });
      const original = vm.runInNewContext(`(${member.valueSource})`, ctx);
      const inline = vm.runInNewContext(member.expressionSource, ctx);
      const a = original(...sample);
      const same = Object.is(a, inline) || JSON.stringify(a) === JSON.stringify(inline);
      if (!same) mismatches.push({ sample, original: stable(a), inline: stable(inline) });
    } catch (e) {
      mismatches.push({ sample, error: String(e && e.message ? e.message : e) });
    }
  }
  semanticChecks.push({ member: member.name, kind: member.kind, checked: samples.length, mismatches });
}
const semanticMismatches = semanticChecks.filter((c) => c.mismatches.length > 0);
const categoryCounts = {};
for (const m of functionMembers) categoryCounts[m.kind] = (categoryCounts[m.kind] ?? 0) + 1;

const output = {
  schema: 'ob-recover.proxy-function-reference/1',
  capturedBy: 'deepseek-independent-node-vm',
  independence: 'Uses only the archived source bytes, Babel for source/AST slicing, and node:vm for the decoder and semantic checks. It imports no OB-Recover code and does not use OB-Recover output.',
  source: {
    file: SCRIPT_REL,
    chars: source.length,
    bytes: Buffer.byteLength(source, 'utf8'),
    sha256: sourceSha256,
  },
  positionBase: 'lineNumber and columnNumber are 0 based, matching the CDP convention used by OB-Recover.',
  objectName: '_0x27a7e9',
  method: {
    decoder: 'The archived _0xodf/_0x374d/_0x3a3a declarations and the decoder rotation expression are executed in node:vm; computed member-key expressions are evaluated as literal-argument calls to this decoder.',
    classification: 'A function member is in scope only when its body is one return expression, every parameter is used exactly once, and the expression is a simple two-parameter binary/comparison/logical expression or a call of the first parameter with the remaining parameters in order.',
    callSites: 'Every CallExpression whose callee is _0x27a7e9.<member> or _0x27a7e9[decoded-key] is listed. expected is null when inlining could change evaluation because of spread, argument count, or an unsupported body.',
    vmCheck: 'For every supported member, the original function and the inline expression are evaluated with representative arguments. Literal-argument call sites are also checked one by one.',
  },
  counts: {
    objectMembers: functionMembers.length + nonFunctionMembers.length,
    functionMembers: functionMembers.length,
    nonFunctionMembers: nonFunctionMembers.length,
    categories: categoryCounts,
    callSites: calls.length,
    unresolvedComputedCalls: unresolvedCalls.length,
    literalChecks: calls.filter((c) => c.literalCheck.status === 'match').length,
    literalMismatches: calls.filter((c) => c.literalCheck.status === 'mismatch').length,
    semanticChecks: semanticChecks.length,
    semanticMismatches: semanticMismatches.length,
  },
  vm: {
    allSemanticChecksPass: semanticMismatches.length === 0,
    mismatches: semanticMismatches,
    checks: semanticChecks,
  },
  nonFunctionMembers,
  members: functionMembers,
  calls,
  unresolvedCalls,
};

mkdirSync(ROOT + 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/reference', { recursive: true });
writeFileSync(OUT, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({
  out: OUT_REL,
  sourceSha256,
  counts: output.counts,
  vm: { allSemanticChecksPass: output.vm.allSemanticChecksPass, mismatches: semanticMismatches.length },
}, null, 2));
if (semanticMismatches.length > 0 || calls.some((c) => c.literalCheck.status === 'mismatch')) process.exitCode = 1;
