/**
 * 请求详情里的一行一行：标题、依据、可点的位置、参数框
 */
import { type RelatedWriter } from '../../../core/field-writers.js';
import { describeHit, type CipherHit } from '../../../core/cipher-search.js';
import { type IrNode } from '../../../core/algorithm-ir.js';
import { setStatus } from './log.js';

/** 复制一段文字到剪贴板的一行（瑞数、挑战页两节里复制 HTML、脚本地址和源码） */
export function copyLine(label: string, get: () => string | null | undefined): HTMLElement {
  return actionLink(label, '复制到剪贴板', () => {
    const t = get();
    if (!t) { setStatus(label + '：没有内容'); return; }
    void navigator.clipboard.writeText(t).then(() => setStatus('✅ 已复制（' + t.length.toLocaleString() + ' 个字符）'), (e) => setStatus('复制失败：' + (e instanceof Error ? e.message : String(e))));
  });
}
export function provLine(cls: string, text: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'req-prov-line ' + cls;
  d.textContent = text;
  return d;
}
/**
 * 2026-12-05 用户：「加密字段这里界面优化一下，有点乱了，比如加密方式如果是确定的就不要写确定这两个字了，直接写加密方式就好了」。
 * 结论一行：小标题加粗（值、加密方式、加密位置、写入位置……），冒号后面直接是结论；核对不出来的照旧写「不确定」。
 * hint：跟在后面的灰色小字（怎么操作）；tip：悬停说明（在哪些脚本里找过之类的细节）。依据另起一行，用 provEvidence
 */
export function provHead(cls: string, label: string, text: string, o: { hint?: string; tip?: string } = {}): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'req-prov-line ' + cls;
  d.dataset.role = 'head';
  const b = document.createElement('span');
  b.className = 'req-prov-label';
  b.textContent = label + (text ? '：' : '');
  d.append(b, text);
  if (o.hint) { const h = document.createElement('span'); h.className = 'req-prov-hint'; h.textContent = '（' + o.hint + '）'; d.appendChild(h); }
  if (o.tip) d.title = o.tip;
  return d;
}
/**
 * 结论的依据、查过什么：灰色小字。
 * 2026-12-06 用户（截图：「加密位置」下面的「依据：发这次请求之前 67 毫秒页面从这一处调用了……」，参数框下面的「依据：用上面的密钥在本地按标准 SM4-ECB 解……」）：
 * 「这些依据不用显示」。「依据：」开头的行都不显示（元素还在，核对脚本照样读得到）；别的灰色小字（怎么操作、重新打开页面会不会换……）照常显示。
 * 2026-12-07 用户（截图圈出「加密过程」下面的「「每次相同 / 每次不同」是和同一个函数的另外 2 次调用比出来的；每一步写的都是……」
 * 和「当密文解：8 个脚本里的 38 处加密调用附近的 12461 个字面量当密钥……试了 377205 种组合，都解不开」）：「这些不需要显示」。
 * 怎么比出来的、试了什么都没试出来的说明传 hide，同样不显示、元素还在
 */
export function provEvidence(text: string, o: { hide?: boolean } = {}): HTMLDivElement {
  const d = provLine('info', text);
  d.dataset.role = 'ev';
  if (o.hide || text.startsWith('依据：')) d.style.display = 'none';
  return d;
}
/**
 * 2026-12-16 用户（截图圈出「加密方式：不确定」下面的「记录到 80 次加密调用……」和「值是 32 个字符……只凭长度定不了」）：「加密方式不确定的就写不确定就行了，不要下面的这么一大段话」。
 * 为什么定不了、查过什么：不显示，还留在那里（核对脚本要用）。下面显示的只有：记录到的加密过程、脚本里改过的摘要常量、
 * 开始记录的那一行，和开始记录之前发的请求的那一句（beforeRecLine）
 */
export function whyUnsure(x: string | HTMLElement): HTMLElement {
  if (typeof x === 'string') return provEvidence(x, { hide: true });
  x.style.display = 'none';
  return x;
}
/** 正在记录，点的是开始记录之前发的请求：只写下一步怎么做，为什么放在悬停说明里 */
export function beforeRecLine(step: string, tip: string): HTMLElement {
  const l = provLine('info', '这次请求是开始记录之前发的：' + step);
  l.title = tip;
  l.dataset.role = 'before';
  return l;
}
/** 点一下就定位（或开始记录）的行：悬停时加下划线 */
export function provClick<T extends HTMLElement>(el: T, tip: string, onClick: () => void): T {
  el.style.cursor = 'pointer';
  el.dataset.link = '1';
  el.title = tip;
  el.addEventListener('click', onClick);
  return el;
}
/** 详情里的一节：标题 + 内容 */
export function reqSection(title: string, tip?: string, count?: number): { box: HTMLElement; body: HTMLElement } {
  const box = document.createElement('section');
  box.className = 'req-section';
  const h = document.createElement('div');
  h.className = 'req-section-title';
  h.textContent = title;
  if (count !== undefined) { const c = document.createElement('span'); c.className = 'req-count'; c.textContent = String(count); h.appendChild(c); }
  if (tip) h.title = tip;
  const body = document.createElement('div');
  body.className = 'req-section-body';
  box.append(h, body);
  return { box, body };
}
export const ROLE_TEXT: Record<RelatedWriter['role'], string> = {
  last: '调用栈上最后一次写入',
  'on-stack': '在调用栈上',
  branch: '在调用栈上的分支里（这次走没走要断点确认）',
  'called-before': '发请求前调用过',
  used: '写进的对象发请求前被用到',
  callback: '回调里写入',
  'after-call': '在发请求那一行之后（这次还没执行到）',
  // 2026-12-04 用户（mytokencap 的 code）：「为什么这里写发请求时不在调用栈上，是什么意思」。这一类只是没法从调用栈确认，不是说不是这里：把「未确认」写在前面
  elsewhere: '未确认是这次请求用的（发请求时不在调用栈上）',
};
/** 标签的悬停说明 */
export const ROLE_TIP: Partial<Record<RelatedWriter['role'], string>> = {
  'called-before': '这一行所在的函数在发请求之前就执行完返回了，所以请求发出那一刻的调用栈上没有它；调用它的函数还在调用栈上，调完它才去发的请求。'
    + '隔了几层的写出中间经过的函数。标了「静态推断」的：有一层调用只是按名字对上的，或者在这次不一定走过的分支里，或者它是传给别的函数的回调。'
    + '要看它这次算出的值，在这一行下断点再发一次请求',
  used: '这一行把字段写进一个存起来的对象（页面加载时就算好的、几个函数共用的）。写它的代码发请求时早就执行完了，所以调用栈上没有它；'
    + '调用栈上的函数在发请求之前用到了这个对象。这是静态推断：用到这个对象不等于这次请求用了这个字段。'
    + '在这一行下断点再发一次请求确认（页面加载时执行的那种，要刷新页面才会停）',
  callback: '这一处所在的函数是传给别的函数的回调（请求拦截器、beforeSend 之类）。它在发请求之前被调用、改完就返回了，所以请求发出那一刻的调用栈上没有它；'
    + '是不是这次请求用的，在这一行下断点再发一次请求确认',
  elsewhere: '请求发出那一刻，浏览器记下的调用栈（从发出请求的那一行往上，含异步的上一段）里没有这一行所在的函数，也没看出调用栈上的函数在发请求之前调用过它。'
    + '这不是说不是这里：可能是更早调用过、已经返回的函数，也可能是别的请求用的。在这一行下断点再发一次请求确认',
};
/** 几个参数放进一个框（extra：不是记录到的参数、另外算出来的，如由私钥算出的公钥），各自是怎么拼成的、说明写在框下面 */
export function paramsBlock(ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[], extra: ParamRow[] = []): HTMLElement[] {
  const out: HTMLElement[] = [paramBox([...ps.map((p) => p.row), ...extra])];
  for (const p of ps) {
    if (p.formula) out.push(provLine('info', p.row.k + ' = ' + p.formula));
    out.push(...p.notes);
  }
  return out;
}
/** 步骤写进一个框；鼠标停在一步上看它是怎么知道的 */
export function stepsBox(st: { steps: IrNode[]; lines: string[] }): HTMLElement {
  const box = paramBox(st.lines);
  box.classList.add('arith-steps');
  Array.from(box.children).forEach((row, i) => { const ev = st.steps[i]?.ev; if (ev) (row as HTMLElement).title = ev; });
  return box;
}
/** 一行可以点的说明 */
export function provLink(cls: string, text: string, tip: string, onClick: () => void): HTMLDivElement {
  return provClick(provLine(cls, text), tip, onClick);
}
/** 要用户动手的一行（开始记录加密调用）：一直是蓝色 */
export function actionLink(text: string, tip: string, onClick: () => void): HTMLDivElement {
  const l = provLink('info', text, tip, onClick);
  l.dataset.role = 'action';
  return l;
}
/**
 * 解开密文后的细节（describeHit）。2026-12-05 用户嫌乱：密文的长度、填充在开头和结论里已经写了，不再重复（Salted__ 那种要说明的除外）；依据用灰色小字、放在最后
 */
export function hitDetails(h: CipherHit): HTMLElement[] {
  const rows: string[] = [];
  let ev: HTMLElement | null = null;
  for (const d of describeHit(h)) {
    if (d.startsWith('密文：') && !h.derived) continue;
    if (d.startsWith('填充：') && h.padding && h.padding !== 'None') continue;
    if (d.startsWith('依据：')) ev = provEvidence(d); else rows.push(d);
  }
  const out: HTMLElement[] = rows.length ? [paramBox(rows)] : [];
  if (ev) out.push(ev);
  return out;
}
/** 参数框里的一行，值原样写（不加引号、不转义）：k 名字，v 值本身，m 下面的小字（长度、变量名、来历） */
/** pre：值里的换行照原样显示、照原样复制（PEM） */
export interface ParamRow { k: string; v: string; m: string; pre?: boolean }
/**
 * 2026-12-05 用户（截图：密钥、IV 两行）：「如果是有密钥、IV这种能不能像上面这样有个框把他们一起写进去」。
 * 参数（密钥、IV、口令、盐……）放进一个框，一个参数一行：左边是名字，右边上面是值本身（等宽字体），下面一行小字是长度、十六进制、来历。
 * 每一行的文字和原来那一行一样（「密钥：32 字节，"…"（十六进制 …）——记录到的变量 c」），只是分了几段、换了排法。
 * 2026-12-07 用户（截图：AES 的密钥框、SM2 签名的几行）：「其它的加密能不能也像AES这样，清楚一点，把加密相关参数的放一个框里包括要加密的消息什么的」。
 * 也收 ParamRow（消息、私钥、公钥、用户 ID 这类值原样写的）；值超过 600 个字符的先显示前面一段，点一下展开
 */
export function paramBox(lines: (string | ParamRow)[]): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'req-params';
  box.dataset.role = 'params';
  const span = (cls: string, text: string): HTMLSpanElement => { const x = document.createElement('span'); x.className = cls; x.textContent = text; return x; };
  for (const line of lines) {
    const row = provLine('info', '');
    row.dataset.role = 'param';
    if (typeof line !== 'string') {
      if (line.k === '密钥' || line.k === '盐') row.dataset.emphasis = 'key';
      row.append(span('pk', line.k + '：'));
      const val = span('pv', '');
      const full = line.v.length > 20_000 ? line.v.slice(0, 20_000) + '…（共 ' + line.v.length + ' 个字符）' : line.v;
      // 换行要照原样的（PEM）整段显示：8192 位的公钥写成 PEM 也不到 1500 个字符
      const cap = line.pre ? 4000 : 600;
      const pt = span('pt' + (line.pre ? ' ml' : ''), full.length > cap ? full.slice(0, cap) + '…' : full);
      if (full.length > cap) {
        let open = false;
        pt.title = '共 ' + line.v.length + ' 个字符：点一下展开 / 收起';
        pt.style.cursor = 'pointer';
        pt.addEventListener('click', () => { open = !open; pt.textContent = open ? full : full.slice(0, cap) + '…'; });
      }
      val.append(pt, span('pm', line.m));
      row.append(val);
      box.append(row);
      continue;
    }
    const cut = line.indexOf('：');
    const label = cut > 0 && cut <= 12 ? line.slice(0, cut + 1) : '';
    const rest = line.slice(label.length);
    if (label) row.append(span('pk', label));
    const val = span('pv', '');
    // 「32 字节，"文字"（十六进制 …）——来历」/「16 字节，十六进制 …——来历」：值本身单独一行，别的是下面的小字
    // px：只为连成一句话用的标点（逗号、括号），分开排之后不显示
    const m = /^(\d+ 字节)，("(?:[^"\\]|\\.)*")（(十六进制 [0-9a-f]+)）([\s\S]*)$/.exec(rest);
    const hex = m ? null : /^(\d+ 字节)，(十六进制) ([0-9a-f]+)([\s\S]*)$/.exec(rest);
    const quoted = /^("(?:[^"\\]|\\.)*")(——[\s\S]*)$/.exec(rest);
    if (m) val.append(span('pm', m[1]), span('px', '，'), span('pt', m[2]), span('px', '（'), span('pm', m[3]), span('px', '）'), span('pm', m[4]));
    else if (hex) val.append(span('pm', hex[1]), span('px', '，'), span('pm', hex[2]), span('px', ' '), span('pt', hex[3]), span('pm', hex[4]));
    else if (quoted) val.append(span('pt', quoted[1]), span('pm', quoted[2]));
    else val.append(span('pn', rest));
    row.append(val);
    box.append(row);
  }
  return box;
}
