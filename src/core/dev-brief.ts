/**
 * 2026-12-10 未知自定义算法第 2 步：开发者简报（开发流程文档 C3）。从证据包（evidence-case.ts，已脱敏）生成一段能直接贴给开发 AI 或人看的文字：
 * 目标接口、字段位置、已确认的、已排除的、写入栈、关键源码片段、疑似常量/key、疑似时间基准/offset、还缺什么、建议断点、最小复现步骤、样本。
 * 只用证据包里的东西（都已经脱敏、按值抹过），不再碰原始请求。
 */
import { caseWhereLabel, type EvidenceCase } from './evidence-case.js';

const LEVEL_TEXT: Record<EvidenceCase['level'], string> = {
  L0: 'L0：只看到字段，还没找到写它的代码',
  L1: 'L1：找到了写入点，算法还没认出来',
  L2: 'L2：有候选的算法，还没在多组样本上全部定下来',
  L3: 'L3：多组样本逐字相同',
};

const pick = (c: EvidenceCase, re: RegExp): string[] => c.panelLines.filter((l) => !l.code && re.test(l.text)).map((l) => l.text);
const list = (xs: string[], none = '（没有）'): string => (xs.length ? xs.map((x) => '- ' + x.replace(/\n/g, '\n  ')).join('\n') : none);
const uniq = (xs: string[]): string[] => [...new Set(xs)];

export function devBrief(c: EvidenceCase): string {
  const p = c.pipeline;
  const out: string[] = [];
  out.push('# 开发者简报：' + c.endpoint.method + ' ' + c.endpoint.path + ' 的「' + c.field.path + '」');
  out.push('');
  out.push('OB-Recover 生成于 ' + c.createdAt + '。密码、Cookie 值、完整令牌已遮盖（' + (c.scrubbed ? '说明文字里另外按值抹了 ' + c.scrubbed + ' 处' : '说明文字里没有要抹的值') + '）；完整样本在证据包 case.json（' + c.caseId + '）。');
  out.push('');
  out.push('目标接口：' + c.endpoint.method + ' ' + c.endpoint.origin + c.endpoint.path);
  out.push('字段位置：' + caseWhereLabel(c.field.location) + ' ' + c.field.path + (c.field.shape ? '（' + c.field.shape + '）' : '') + '，这一页有 ' + c.samples.length + ' 个样本');
  out.push('现在到哪一步：' + LEVEL_TEXT[c.level]);
  out.push('');

  out.push('## 已确认的');
  // 12-10 Codex 任务 D：有对不上的、有认不出的一段时，管线各步不算已确认，写在「还不清楚的」里
  const pipeOk = !!p && p.exact === p.n && p.n > 0 && !p.unknown;
  if (p && pipeOk) {
    out.push('管线（先算的在前）：' + (p.exact === p.n ? '这一页 ' + p.n + ' 个样本按它算出的值和线上的逐字相同' : p.n + ' 个样本里 ' + p.exact + ' 个逐字相同'));
    out.push(list(p.steps.map((s) => s)));
    if (p.unsure.length) out.push('其中这一页的值定不下来的：\n' + list(p.unsure));
  }
  const ok = c.panelLines.filter((l) => l.kind === 'ok' && !l.code).map((l) => l.text);
  out.push(pipeOk ? (ok.length ? '面板上的结论：\n' + list(ok) : '') : list(ok));
  out.push('');

  out.push('## 核对过的、已排除的（面板上不显示的依据）');
  out.push(list(c.checks));
  out.push('');

  out.push('## 写入栈');
  out.push(list(pick(c, /写入位置|加密位置|调用栈|调用处|调用了|帧/)));
  out.push('');

  out.push('## 关键源码片段');
  const code = c.panelLines.filter((l) => l.code).map((l) => l.text);
  out.push(code.length ? code.map((t) => '```\n' + t + '\n```').join('\n') : '（没有）');
  out.push('');

  out.push('## 疑似常量 / key');
  out.push(list(uniq([...(p?.steps ?? []).filter((s) => /密钥|异或|常量|key/i.test(s)), ...pick(c, /密钥|常量|key|盐/i)])));
  out.push('');

  out.push('## 疑似时间基准 / offset');
  out.push(list(uniq([...(p?.steps ?? []).filter((s) => /时间|毫秒|减去|偏移/.test(s)), ...pick(c, /时间戳|毫秒|发这个请求的时间|偏移/)])));
  out.push('');

  out.push('## 还不清楚的');
  out.push(list(c.unknowns));
  if (p && !pipeOk) out.push('候选管线（先算的在前；' + p.n + ' 个样本里 ' + p.exact + ' 个逐字相同' + (p.unknown ? '，有认不出的一段' : '') + '）：\n' + list(p.steps));
  out.push('');

  out.push('## 还缺什么');
  out.push(list(c.missing));
  out.push('');

  out.push('## 建议断点');
  out.push(list(c.breakpoints));
  out.push('');

  out.push('## 最小复现步骤');
  out.push([
    '1. 在 Chrome 打开 ' + c.endpoint.origin + '，进入会发 ' + c.endpoint.method + ' ' + c.endpoint.path + ' 的页面',
    '2. 打开 DevTools，在上面「建议断点」处下断点',
    '3. 让页面发这个请求（刷新、翻页或点会触发它的按钮），停下后看传进来的参数和算出来的「' + c.field.name + '」',
    '4. 用下面的样本核对：同样的输入算出同样的值，3 个以上样本逐字相同才算定下来',
  ].join('\n'));
  out.push('');

  out.push('## 样本（已脱敏）');
  for (const s of c.samples) {
    out.push('- ' + new Date(s.time).toISOString() + '  ' + caseWhereLabel(c.field.location) + ' ' + c.field.path + ' = ' + s.value);
    out.push('  ' + s.request.method + ' ' + s.request.url);
    if (typeof s.request.body === 'string' && s.request.body) out.push('  正文：' + (s.request.body.length > 600 ? s.request.body.slice(0, 600) + '…' : s.request.body));
  }
  out.push('');
  out.push('## 面板上的原话');
  out.push(list(c.panelLines.filter((l) => !l.code).map((l) => l.text)));
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
