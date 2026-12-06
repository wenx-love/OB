/**
 * 运行时观测记录的类型：断点时取得的解码值（手动断点、页面缓存、沙箱）都写成 DecoderCapture，验证与替换只认这一种记录。
 * 2026-12-02 用户：「capture这个模块我感觉用不到，能不能不要了」——自动捕获（Capture 页）已去掉；
 * 原来的自动捕获引擎只留在 test/helpers/capture-engine.ts，给测试在 node:vm 里生成真实的观测记录。
 */
import type { CdpPosition } from '../../core/capture-plan.js';

export type CaptureStatus = 'success' | 'capture-failed';

export interface RuntimeValue {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializable?: string;
  description?: string;
  truncated?: boolean;
  /** 2026-12-01：数组、对象的内容预览（V8 的 ObjectPreview 拼成的文字，例如 (7) ["0", "2", …]、{url: "/a", …}；不调用 getter） */
  preview?: string;
  /**
   * 2026-12-02 用户：「悬停在上面时，对象的话能不能显示完整，不用省略号」。只在悬停求值时给：按对象自己的属性拼出的完整写法
   * （字符串不截断、嵌套对象与数组展开；不调用 getter），格式与 preview 相同
   */
  full?: string;
  /** 2026-12-02：断点读到的变量是对象时的句柄（只在这一次暂停里有效），点开行尾的值时按它取完整写法 */
  objectId?: string;
}

/** 命中断点的类型（入口、return、同一位置两者都是） */
export type BpKind = 'entry' | 'exit' | 'both';

/** 一次观测发生在捕获链的哪个阶段失败；只在 captureStatus !== 'success' 时有意义 */
export type CaptureFailureStage = 'openPending' | 'advance' | 'failPending' | 'stopNow';

/**
 * Phase 4.7 方案 D：逐条观测的运行时元数据。
 * 去重表按「参数 + 返回值」合并记录，但每条原始观测的栈帧信息必须可追溯，
 * 因此这些字段不进合并键，而是按观测逐条追加到 DecoderCapture.observations 里。
 * 取不到的字段一律缺失（undefined），不填猜测值。
 */
export interface CaptureObservationMeta {
  /** 全局观测序号（每次 record() 递增，与被合并成的记录序号无关） */
  seq: number;
  /** 实际匹配到的 CallFrame 深度：frames.length（栈深），来自该次暂停的真实栈 */
  depth: number;
  /** 实际匹配到的 CallFrame 的函数名，来自 frames[0].functionName */
  frameName: string;
  /** 真实命中的断点 ID；未命中任何本插件断点（例如单步归属）时缺失 */
  hitBreakpointId?: string;
  /** 命中断点的类型，与 hitBreakpointId 同时存在 */
  hitBreakpointKind?: BpKind;
  /** 调用方帧位置（frames[1]），取不到时为 undefined */
  callLocation?: CdpPosition;
  /** 入口观测时刻（来自入口暂停，不是记账时刻） */
  timestamp: number;
  /** 该次观测自身的状态 */
  status: CaptureStatus;
  /** 失败阶段；成功时缺失 */
  failureStage?: CaptureFailureStage;
  // 参数、返回值、失败原因不在这里：它们都在合并键里，同一条记录的所有观测必然相同，逐条再存一份只会让面板消息变大
}

export interface DecoderCapture {
  key: string;
  scriptId: string;
  scriptUrl: string;
  functionName: string;
  functionLocation: CdpPosition;
  callLocation: CdpPosition;
  /**
   * Phase 3.2：这条记录（同参数、同返回值）对应的全部不同调用位置。
   * 去重键不含调用位置，同一结果来自多个调用点时只合并计数；这里补全位置，
   * 让验证层能把记录绑定到 AST CallExpression。callLocation 保持原义（首次出现）。
   */
  callLocations: CdpPosition[];
  /** callLocations 超过上限被截断时为 true：位置列表不完整，不能据此断言「全部调用点」 */
  callLocationsTruncated?: boolean;
  arguments: RuntimeValue[];
  returnValue?: RuntimeValue;
  captureStatus: CaptureStatus;
  reason?: string;
  count: number;
  /**
   * 记录来源：'manual' = 手动断点模式在用户暂停的帧里求值得到（重新执行一次调用，不是原调用当时的返回值，也不是独立观测）；
   * 缺省或 'auto' = 自动捕获引擎在真实调用的入口和 return 处读到。验证层据此不让手动求值叠加观测次数。
   */
  origin?: 'auto' | 'manual';
  /**
   * 手动记录的取得方式：evaluate = 在暂停帧里重新调用一次；cache-read = 只读地从解码函数的私有缓存取页面已算出的值（M 行）；
   * sandbox = 在与页面隔离的沙箱里运行切出的解码代码算出，且同一解码函数的沙箱值已与运行时值核对一致（T 行）；
   * scope-read = 2026-12-06：解码结果存在断点处看得到的变量里（变量唯一的一次赋值就是这个调用，held-results.ts），只读地读出
   */
  manualSource?: 'evaluate' | 'cache-read' | 'sandbox' | 'scope-read';
  /** sandbox 记录：核对时与运行时值一致的调用点个数 */
  sandboxCrossChecked?: number;
  /** 2026-12-01：沙箱值的信任来源——runtime：与页面求值、缓存读到的值核对；state：页面此刻的字符串数组与沙箱旋转后的数组相同（页面里读不到解码值时） */
  sandboxTrust?: 'runtime' | 'state' | 'cache' | 'rotating';
  /**
   * 2026-12-04 易盾：这个调用点的解码函数绑定只靠静态证明不了（脚本里有内容无法读取、可能给它重新赋值的 eval），
   * 断点处已核对它此刻指向的函数就是这个解码函数（[[FunctionLocation]]）。值是原因；验证与预检据此只对这个位置放行那条 eval
   */
  runtimeIdentity?: string;
  /** 全局捕获序号（首次/最近一次出现），用于区分数组旋转阶段与稳定阶段 */
  firstSeq: number;
  lastSeq: number;
  timestamp: number;
  /**
   * Phase 4.7 方案 D：这条合并记录包含的每一次原始观测的元数据（栈帧深度、帧名、命中断点等）。
   * 去重合并只合并「参数 + 返回值」，逐条观测的元数据在这里保留，因此同一组里不同 depth 的观测可以区分。
   * 超过 MAX_OBSERVATIONS 上限时只保留最早的若干条，并设置 observationsTruncated。
   * 字段缺失的旧记录（Phase 4.7 之前）读出来是 undefined，读取方必须容忍。
   */
  observations?: CaptureObservationMeta[];
  /** observations 被上限截断时为 true：不能据此断言「这条记录的全部观测深度」 */
  observationsTruncated?: boolean;
}

export type CaptureTransport = (method: string, params?: Record<string, unknown>) => Promise<any>;

/** 悬停时函数源码最多给这么多字符（超过的截断；截断的不格式化）。2026-12-02 原来是 4000，别的脚本里的长函数挤在一行 */
export const FN_SOURCE_MAX = 200_000;
