/**
 * M 行（2026-11-28）：用户断点命中后，只读地从解码函数的私有缓存里取已解码的值。
 *
 * 为什么不重新调用解码函数：Chrome 155 的 V8 在 throwOnSideEffect 下，拒绝任何含缓存写入的解码函数调用（即使命中缓存），
 * jsjiami 等带缓存的解码器在手动模式下因此总是证据不足；而「禁止副作用」是方案规定不许放宽的约束。
 * 缓存里的值是页面这次运行中真实调用算出并存下的；I2 第 3 条的证明（src/core/private-cache.ts）保证：
 * 缓存私有、写入的就是返回值、键是实参的单射，并且同一个键实参在所有调用点总配同一组其余实参。
 * 所以按证明给出的键规则从缓存读到的值，就是这组实参的解码结果。读取只经 CDP 读属性，不执行页面任何代码。
 *
 * 前提沿用第 3 条已记录的前提（字符串数组只在第一次调用时创建、之后只被轮换）；缓存里没有的键（这组实参还没被解码过）读不到，保留原调用。
 */
import type { CdpPosition } from './capture-plan.js';
import type { ValidationScript } from './capture-validation.js';
import { getScriptAst } from './capture-validation.js';
import { findFunctionPathsByEntry } from './ast-locate.js';
import { analyzeFunctionFeatures } from './function-features.js';
import { applyPrivateCache, cacheShapeRecipe, type CacheKeyRecipe } from './private-cache.js';
import type { RuntimeValue } from '../extension/debugger/capture-engine.js';

export type { CacheKeyRecipe };

export interface CacheReadPlan {
  recipe: CacheKeyRecipe;
  /** 证明里记下的、静态检查证明不了的前提 */
  assumptions: string[];
}

/** 解码函数（按入口定位）有可证明的私有取值缓存时，给出读取缓存的键规则；否则 null */
export function cacheReadPlanFor(script: ValidationScript, functionEntry: CdpPosition): CacheReadPlan | null {
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  if (fns.length !== 1) return null;
  const feats: any = applyPrivateCache(fns[0], analyzeFunctionFeatures(fns[0]));
  const proof = (feats.privateCaches ?? []).find((p: any) => p.ok);
  return proof ? { recipe: proof.recipe as CacheKeyRecipe, assumptions: proof.assumptions ?? [] } : null;
}

/** 2026-12-02：只按形状推出的缓存键规则（cacheShapeRecipe），读出的值只用来核对沙箱，不直接替换 */
export function cacheEvidenceRecipeFor(script: ValidationScript, functionEntry: CdpPosition): CacheKeyRecipe | null {
  const { ast } = getScriptAst(script);
  if (!ast) return null;
  const fns = findFunctionPathsByEntry(ast, functionEntry);
  return fns.length === 1 ? cacheShapeRecipe(fns[0]) : null;
}

/**
 * 按键规则和这次调用的实参算出缓存键（JS 的 + 语义：任一侧是字符串就拼接，否则相加），返回属性名字符串。
 * e 是运行时从闭包读到的数组元素（recipe.e 为 array 时必须提供）。算不出来时返回 null。
 */
export function cacheKeyFor(recipe: CacheKeyRecipe, args: RuntimeValue[], e: RuntimeValue | null): string | null {
  const p = args[recipe.paramIndex];
  if (!p || p.type !== 'number' || typeof p.value !== 'number' || !Number.isFinite(p.value)) return null;
  const pv = p.value + recipe.delta;
  let ev: string | number | null = null;
  if (recipe.e === null) return String(pv);
  if (recipe.e.kind === 'literal') ev = recipe.e.value;
  else {
    if (!e || (e.type !== 'string' && e.type !== 'number') || e.value === undefined || (e as any).truncated) return null;
    ev = e.value as string | number;
  }
  const sum: string | number = recipe.side === 'P+E' ? (pv as any) + (ev as any) : (ev as any) + (pv as any);
  return String(sum);
}
