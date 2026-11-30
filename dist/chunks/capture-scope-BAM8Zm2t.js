import { _ as _traverse, p as parseCode, l as libExports } from "./parser-BkVF2QPK.js";
const traverse = typeof _traverse === "function" ? _traverse : _traverse.default;
function pos(p) {
  return { lineNumber: p.line - 1, columnNumber: p.column };
}
const ownerIndexes = /* @__PURE__ */ new WeakMap();
function ownedFunctionPaths(file, ownerStart) {
  let idx = ownerIndexes.get(file);
  if (!idx) {
    const built = /* @__PURE__ */ new Map();
    const add = (k, path) => {
      if (typeof k !== "number") return;
      const list = built.get(k);
      if (!list) built.set(k, [path]);
      else if (list[list.length - 1] !== path) list.push(path);
    };
    traverse(file, {
      Function(path) {
        const node = path.node;
        const parent = path.parent;
        add(node.start, path);
        const holds = libExports.isVariableDeclarator(parent) && parent.init === node || libExports.isAssignmentExpression(parent) && parent.right === node || libExports.isObjectProperty(parent) && parent.value === node;
        if (holds) add(parent.start, path);
      }
    });
    ownerIndexes.set(file, built);
    idx = built;
  }
  return idx.get(ownerStart) ?? [];
}
function computeCapturePlan(source, ownerStart, ast) {
  const file = ast ?? parseCode(source);
  const found = { plan: null };
  const visitFn = (path) => {
    {
      if (found.plan) {
        path.stop();
        return;
      }
      const node = path.node;
      const parent = path.parent;
      let owned = node.start === ownerStart;
      if (!owned) {
        const holds = libExports.isVariableDeclarator(parent) && parent.init === node || libExports.isAssignmentExpression(parent) && parent.right === node || libExports.isObjectProperty(parent) && parent.value === node;
        owned = holds && parent.start === ownerStart;
      }
      if (!owned) return;
      const paramNames = [];
      for (const p of node.params) {
        if (libExports.isIdentifier(p)) paramNames.push(p.name);
        else {
          found.plan = { supported: false, reason: "non-identifier parameter (destructuring/default/rest) is not supported", returns: [], paramNames };
          path.stop();
          return;
        }
      }
      if (!libExports.isBlockStatement(node.body) || !node.loc || !node.body.loc) {
        found.plan = { supported: false, reason: "expression-bodied function has no block body to place return/closing breakpoints", returns: [], paramNames };
        path.stop();
        return;
      }
      const returns = [];
      path.traverse({
        Function(inner) {
          inner.skip();
        },
        ReturnStatement(r) {
          if (r.node.loc) returns.push(pos(r.node.loc.start));
        }
      });
      const end = node.body.loc.end;
      const firstStmt = node.body.body[0];
      const entryLoc = firstStmt && firstStmt.loc ? firstStmt.loc.start : { line: end.line, column: Math.max(0, end.column - 1) };
      found.plan = {
        supported: true,
        entry: pos(entryLoc),
        returns,
        closing: pos({ line: end.line, column: Math.max(0, end.column - 1) }),
        paramNames
      };
      path.stop();
    }
  };
  for (const fp of ownedFunctionPaths(file, ownerStart)) {
    visitFn(fp);
    if (found.plan) break;
  }
  return found.plan ?? { supported: false, reason: "function node not found at the given offset", returns: [], paramNames: [] };
}
function sourceFingerprint(source) {
  let h1 = 2166136261;
  let h2 = 5381;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = Math.imul(h2, 33) + c | 0;
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}
function makeScope(requestId, scriptId, scriptUrl, source) {
  return { requestId, scriptId, scriptUrl, sourceLength: source.length, sourceHash: sourceFingerprint(source) };
}
function sourceMatchesScope(scope, source) {
  return source.length === scope.sourceLength && sourceFingerprint(source) === scope.sourceHash;
}
function createScopeState(scope) {
  return {
    scope,
    status: "bound",
    boundScriptId: scope.scriptId,
    lastBoundScriptId: scope.scriptId,
    epoch: 0,
    skipped: { "url-mismatch": 0, "source-mismatch": 0, "duplicate-copy": 0, "already-bound": 0, ambiguous: 0, "stale-document": 0 },
    revokedScriptIds: []
  };
}
function filterTargetsToScope(targets, scope) {
  const kept = [];
  const dropped = [];
  for (const t of targets) (t.scriptId === scope.scriptId && t.scriptUrl === scope.scriptUrl ? kept : dropped).push(t);
  return { kept, dropped };
}
function onScopePageReset(state) {
  state.status = "awaiting-rebind";
  state.boundScriptId = null;
  state.epoch++;
}
function precheckInstrumentation(state, scriptId, url) {
  if (state.status === "ambiguous") return skip(state, "ambiguous", "目标脚本在当前文档中无法唯一辨认，已停止追加布点");
  if (scriptId === state.boundScriptId) return skip(state, "already-bound", `脚本 ${scriptId} 已是本次目标`);
  if (url !== state.scope.scriptUrl) return skip(state, "url-mismatch", `脚本 ${scriptId} 不是本次目标（URL 不同）`);
  return null;
}
function decideWithSource(state, scriptId, source) {
  if (!sourceMatchesScope(state.scope, source)) {
    return skip(state, "source-mismatch", `脚本 ${scriptId} 与目标同 URL 但源码不同，不是本次目标`);
  }
  if (state.status === "awaiting-rebind") {
    state.status = "bound";
    state.boundScriptId = scriptId;
    state.lastBoundScriptId = scriptId;
    return { kind: "arm", rebind: true };
  }
  if (state.epoch === 0) {
    return skip(state, "duplicate-copy", `脚本 ${scriptId} 是目标的同源码副本，不属于本次目标 ${state.boundScriptId}`);
  }
  const prev = state.boundScriptId;
  state.status = "ambiguous";
  state.boundScriptId = null;
  markRevoked(state, prev);
  markRevoked(state, scriptId);
  const d = skip(state, "ambiguous", `新文档中出现多份同 URL 同源码的脚本（${prev}、${scriptId}），无法唯一辨认：已撤销 ${prev} 的断点与证据，停止追加布点`);
  return { ...d, revoke: [prev] };
}
function markRevoked(state, scriptId) {
  if (!state.revokedScriptIds.includes(scriptId)) state.revokedScriptIds.push(scriptId);
}
function skip(state, reason, detail) {
  state.skipped[reason]++;
  return { kind: "skip", reason, detail };
}
function summarizeScope(state) {
  return {
    requestId: state.scope.requestId,
    scriptId: state.boundScriptId,
    lastBoundScriptId: state.lastBoundScriptId,
    originalScriptId: state.scope.scriptId,
    scriptUrl: state.scope.scriptUrl,
    sourceHash: state.scope.sourceHash,
    sourceLength: state.scope.sourceLength,
    status: state.status,
    epoch: state.epoch,
    skipped: { ...state.skipped },
    revokedScriptIds: [...state.revokedScriptIds]
  };
}
async function handleInstrumentation(state, scriptId, deps) {
  const disarm = (id) => {
    if (typeof deps.disarm === "function") deps.disarm(id);
    else deps.log("error", `插桩：调用方未提供 disarm，无法撤销脚本 ${id} 的断点与证据`);
  };
  const url = deps.getUrl(scriptId);
  const epoch = state?.epoch;
  const stale = () => state !== null && state.epoch !== epoch;
  const staleOutcome = (analyzed, revoked) => {
    state.skipped["stale-document"]++;
    const detail = `插桩：脚本 ${scriptId} 的判定跨越了页面刷新/导航，属于旧文档，结果已作废${revoked?.length ? "，已撤销其断点" : ""}`;
    deps.log("info", detail);
    return { kind: "skipped", reason: "stale-document", detail, sourceFetched: true, analyzed, revoked };
  };
  if (state) {
    const pre = precheckInstrumentation(state, scriptId, url);
    if (pre && pre.kind === "skip") return { kind: "skipped", reason: pre.reason, detail: pre.detail, sourceFetched: false, analyzed: false };
  }
  const source = await deps.getSource(scriptId);
  if (stale()) return staleOutcome(false);
  if (!source) {
    deps.log("warn", `插桩：脚本 ${scriptId} 源码为空，已跳过`);
    return { kind: "skipped", reason: "no-source", detail: "源码为空", sourceFetched: true, analyzed: false };
  }
  let rebind = false;
  if (state) {
    const pre = precheckInstrumentation(state, scriptId, url);
    if (pre && pre.kind === "skip") return { kind: "skipped", reason: pre.reason, detail: pre.detail, sourceFetched: true, analyzed: false };
    const d = decideWithSource(state, scriptId, source);
    if (d.kind === "skip") {
      for (const id of d.revoke ?? []) disarm(id);
      if (d.reason === "ambiguous") deps.log("warn", d.detail);
      return { kind: "skipped", reason: d.reason, detail: d.detail, sourceFetched: true, analyzed: false, revoked: d.revoke };
    }
    rebind = d.rebind;
    if (rebind) deps.log("info", `插桩：新文档中的脚本 ${scriptId} 与目标源码一致，已重新绑定（请求 ${state.scope.requestId}）`);
  }
  let targets;
  try {
    targets = deps.buildTargets(scriptId, url, source);
  } catch (e) {
    const detail = `插桩：脚本 ${scriptId} 分析失败：${e?.message ?? e}`;
    deps.log("error", detail);
    return { kind: "skipped", reason: "analysis-failed", detail, sourceFetched: true, analyzed: true };
  }
  if (targets.length === 0) {
    if (state) deps.log("warn", `插桩：目标脚本 ${scriptId} 没有达到门槛的候选解码函数`);
    return { kind: "skipped", reason: "no-candidates", detail: "没有候选", sourceFetched: true, analyzed: true };
  }
  const r = await deps.arm(targets);
  if (state && (stale() || state.boundScriptId !== scriptId)) {
    disarm(scriptId);
    markRevoked(state, scriptId);
    if (stale()) return staleOutcome(true, [scriptId]);
    return { kind: "skipped", reason: "ambiguous", detail: `脚本 ${scriptId} 布点期间目标变为无法唯一辨认，已撤销`, sourceFetched: true, analyzed: true, revoked: [scriptId] };
  }
  deps.log("info", `插桩：脚本 ${scriptId} 执行前布置了 ${r.set} 个断点（${targets.length} 个候选，${r.skipped.length} 个跳过，${r.errors.length} 个错误）`);
  return { kind: "armed", set: r.set, targets: targets.length, rebind };
}
export {
  summarizeScope as a,
  computeCapturePlan as b,
  createScopeState as c,
  filterTargetsToScope as f,
  handleInstrumentation as h,
  makeScope as m,
  onScopePageReset as o,
  sourceMatchesScope as s
};
