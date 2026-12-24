/**
 * 请求详情
 */
import { requestLabel, type WireField } from '../../../core/semantic-names.js';
import { classifyFields, FIELD_KINDS, SECRET_GROUPS, groupOf, secretTag } from '../../../core/request-secrets.js';
import { isBinaryString } from '../../../core/binary-payload.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { reqDetailEl } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { provLine, reqSection } from './detail-lines.js';
import { callRec } from './recording-store.js';
import { redirectOf } from './rounds.js';
import { jsonpOfUrl, literalInScripts, prefetchStackViews, wireFieldsOf } from './field-origin.js';
import { LIB_URL, cookieLifeText, cookieSetBy, reqTypeLabel, requests, shortReqUrl } from './requests.js';
import { jumpToFunction } from './code-links.js';
import { challengeSection, riverSection } from './round-section.js';
import { callRecBarEl } from './call-recording.js';
import { renderResponseSection } from './response-section.js';
import { showBodyProvenance, showFieldProvenance } from './field-provenance.js';

/**
 * 2026-12-04 用户：「我只要加密的请求头、Cookie、请求参数、请求体，你分类一下」；去掉「字段（点一个，看是哪里写的）」。
 * 只列值看起来是页面算出来的字段（request-secrets.ts，按形状推测），分四组；其余的收在最后一行，点开才列
 */
function renderRequestFields(r: NetworkRequestInfo): HTMLElement {
  // 2026-12-07 用户（gdtv.cn）：签名、密钥、设备 ID、时间戳分开列（request-secrets.ts 的 classifyFields）；「加密字段」里只剩签名 / 摘要候选
  const kinds = classifyFields(wireFieldsOf(r), r.time);
  const split = { secret: kinds.secret, plain: kinds.plain };
  // 2026-12-06 易盾报告：JSONP 的回调名（返回内容开头调用的函数）不是加密字段，收进明文
  const jp = jsonpOfUrl(r.url);
  const isCallback = (f: WireField): boolean => !!jp && f.where === 'query' && f.path === jp.param && f.value === jp.name;
  // 原样写在页面的脚本里的值（易盾体验页的 id）：页面没有算，不是加密字段。16 个字符以上才算（短的可能碰巧出现），
  // 不看这个请求自己的返回内容和 JSONP 的返回内容（那是服务器给的、可能晚于这个请求）
  const isLiteral = (f: WireField): boolean => f.where !== 'cookie' && f.value.length >= 16 && f.value.length <= 512 && literalInScripts(f.value, r.url);
  const moved = split.secret.filter((x) => isCallback(x.f) || isLiteral(x.f));
  const secret = split.secret.filter((x) => !moved.includes(x));
  const plain = moved.length ? [...moved.map((x) => x.f), ...split.plain] : split.plain;
  // 同一接口的同一个字段只给一个标签（易盾：irToken 一次随机串、一次 Base64，cb 一次拼接（含Base64）、一次拼接（含随机串））：
  // 取这个接口最近各次请求里最多的那个，一样多时取说 Base64 的
  {
    const label = requestLabel({ method: r.method, url: r.url });
    const sibs = requests.filter((x) => x !== r && requestLabel({ method: x.method, url: x.url }) === label).slice(-20);
    if (sibs.length) for (const x of secret) {
      const count = new Map<string, number>([[x.tag, 1]]);
      for (const sb of sibs) for (const g of wireFieldsOf(sb)) {
        if (g.where !== x.f.where || g.path !== x.f.path) continue;
        const t = secretTag(g);
        if (t) count.set(t, (count.get(t) ?? 0) + 1);
      }
      x.tag = [...count].sort((a, b) => b[1] - a[1] || Number(b[0].includes('Base64')) - Number(a[0].includes('Base64')) || a[0].localeCompare(b[0]))[0][0];
    }
  }
  if (secret.length > 0) prefetchStackViews(r);
  const { box, body } = reqSection('加密字段', '签名、摘要候选：值看起来是页面算出来的字段（按值的样子挑出来的：摘要、密文、编码、签名、随机串；名字是 sign、token 这类的整数也算）。密钥候选、设备 ID、请求 ID、人机验证票据、时间戳另列一行。点一个看它的值、加密方式（核对不出来的写不确定）和写入位置', secret.length);
  const out = document.createElement('div');
  out.className = 'req-prov';
  const chipOf = (f: WireField, tag: string | null): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = 'req-field' + (tag ? '' : ' plain');
    b.dataset.field = f.where + ' ' + f.path;
    const n = document.createElement('span');
    n.className = 'req-field-name';
    n.textContent = f.path;
    b.appendChild(n);
    if (tag) { const w = document.createElement('span'); w.className = 'req-field-tag'; w.textContent = tag; b.appendChild(w); }
    const bin = f.where === 'raw-body' && isBinaryString(f.value);
    b.title = bin ? '二进制，' + f.value.length + ' 个字节（点开看十六进制）' : f.value.length > 300 ? f.value.slice(0, 300) + '…（共 ' + f.value.length + ' 个字符）' : f.value;
    b.addEventListener('click', () => {
      box.querySelectorAll('.req-field.active').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      // 整段请求体：没有字段名可找写入位置，按密文找页面里的加解密函数
      void (f.where === 'raw-body' ? showBodyProvenance(r, f, out) : showFieldProvenance(r, f, out));
    });
    return b;
  };
  const groupsOf = (items: { f: WireField; tag: string | null }[], cls: string): HTMLElement[] => SECRET_GROUPS.flatMap((g) => {
    const list = items.filter((x) => groupOf(x.f.where) === g.key);
    if (!list.length) return [];
    const row = document.createElement('div');
    row.className = 'req-group ' + cls;
    const label = document.createElement('span');
    label.className = 'req-group-label';
    label.textContent = g.label;
    const chips = document.createElement('div');
    chips.className = 'req-field-list';
    for (const x of list.slice(0, 60)) chips.appendChild(chipOf(x.f, x.tag));
    if (list.length > 60) chips.appendChild(provLine('info', '……共 ' + list.length + ' 个，只列前 60 个'));
    row.append(label, chips);
    return [row];
  });
  // 2026-12-06 用户（spa14，截图）：「这里没有记录加密调用这个按钮我怎么点？」原来没有看起来加密的字段时不给这一行：
  // 按形状、名字挑会漏，点开的明文字段也要记录才定得了，按钮一直给
  body.appendChild(callRecBarEl());
  body.append(...groupsOf(secret, 'secret'));
  if (!secret.length) body.appendChild(provLine('info muted', '没有看起来加密的字段'));
  // 密钥候选、设备 ID、请求 ID、人机验证票据、时间戳：各一行，点开和加密字段一样看值、写入位置
  for (const k of FIELD_KINDS) {
    const list = kinds[k.key];
    if (!list.length) continue;
    const row = document.createElement('div');
    row.className = 'req-group kind';
    row.dataset.kind = k.key;
    const label = document.createElement('span');
    label.className = 'req-group-label';
    label.textContent = k.label;
    label.title = k.tip;
    const chips = document.createElement('div');
    chips.className = 'req-field-list';
    for (const x of list.slice(0, 30)) chips.appendChild(chipOf(x.f, x.tag));
    row.append(label, chips);
    body.appendChild(row);
  }
  if (r.postDataTruncated) body.appendChild(provLine('warn', r.postData !== undefined ? '正文太大，只拆了前 32 KB' : '正文太大，没有随请求记录下来'));
  if (plain.length) {
    // 按形状推测会漏：其余字段收起来，需要时点开
    const more = document.createElement('button');
    more.className = 'req-more';
    more.textContent = '其余 ' + plain.length + ' 个明文字段';
    let rows: HTMLElement[] | null = null;
    more.addEventListener('click', () => {
      if (rows) { rows.forEach((x) => x.remove()); rows = null; more.textContent = '其余 ' + plain.length + ' 个明文字段'; return; }
      rows = groupsOf(plain.map((f) => ({ f, tag: null })), 'plain');
      more.after(...rows);
      more.textContent = '收起明文字段';
    });
    body.appendChild(more);
  }
  body.appendChild(out);
  return box;
}
/** 详情里跟着 Cookie 变的几块：「加密字段」那一节（fields）；带上的 HttpOnly 的 Cookie、瑞数或挑战页（extra）。next：它们后面的「返回内容」 */
let detailParts: { r: NetworkRequestInfo; fields: HTMLElement; extra: HTMLElement[]; next: HTMLElement } | null = null;
function cookieParts(r: NetworkRequestInfo): HTMLElement[] {
  const kids: HTMLElement[] = [];
  // 2026-12-06（公安部 app.mps.gov.cn 的 JSONP、瑞数的 412 挑战页）：带上的 HttpOnly 的 Cookie 不当字段列（2026-12-04 用户只要页面能算的），
  // 在这里写一行：它们只能由服务器用 Set-Cookie 设，页面脚本读不到也改不了；见到了设它的响应就写是哪个
  if (r.httpOnlyCookies?.length) {
    const names = r.httpOnlyCookies.slice(0, 12).map((n) => { const by = cookieSetBy(n); const last = by[by.length - 1]; return n + (last ? '（' + shortUrl(last.url) + ' 的响应设的，' + cookieLifeText(last) + '）' : ''); });
    kids.push(provLine('info', '另外带了 ' + r.httpOnlyCookies.length + ' 个 HttpOnly 的 Cookie：' + names.join('、') + (r.httpOnlyCookies.length > 12 ? ' 等' : '')
      + '。HttpOnly 的 Cookie 只能由服务器用 Set-Cookie 设，页面脚本读不到也改不了，不是页面算出来的'));
  }
  // 2026-12-06 华能电商：认出是瑞数时，把这次看到的各层写成一节
  const river = riverSection(r);
  if (river) kids.push(river);
  else {
    // 2026-12-06 同花顺：挑战页之后重新打开的文档，写挑战页（瑞数那一节已经写了的不再写）
    const chal = challengeSection(r);
    if (chal) kids.push(chal);
  }
  return kids;
}
/**
 * 选中的这个请求的 Cookie 晚到了（要先发 CORS 预检的，等预检回来才有）：只重画跟着 Cookie 变的几块，别的不动；点开着的字段照样开着，
 * 重新分析一遍（Cookie 的值也是拼签名的材料，前面那一遍没有它）。
 * 2026-12-16 携程实测：点开 signature 以后 0.3 秒 Cookie 才到。原来整个详情重画，点开的字段没有了，分析还在往拿掉的那一块里写：
 * 面板上什么都不出来，要再点一次（和有没有在记录加密调用无关）
 */
export function cookiesCameLate(r: NetworkRequestInfo): void {
  const was = detailParts;
  // 看着的是同一串重定向里的另一次：和它无关
  if (was?.r !== r) return;
  const chips = (box: HTMLElement, of?: string): HTMLElement[] => Array.from(box.querySelectorAll<HTMLElement>('.req-field')).filter((b) => of === undefined || b.dataset.field === of);
  // 同名的有几个时，按是第几个认
  const open = chips(was.fields).find((b) => b.classList.contains('active')), nth = open ? chips(was.fields, open.dataset.field).indexOf(open) : -1;
  const unfolded = !!was.fields.querySelector('.req-group.plain');
  const fields = renderRequestFields(r), extra = cookieParts(r);
  was.fields.replaceWith(fields);
  for (const x of was.extra) x.remove();
  was.next.before(...extra);
  detailParts = { ...was, fields, extra };
  const again = (): HTMLElement | undefined => (open ? chips(fields, open.dataset.field)[nth] : undefined);
  // 「其余明文字段」原来展开着的照样展开；点开的字段收在里面的也展开
  if (unfolded || (open && !again())) fields.querySelector<HTMLElement>('.req-more')?.click();
  again()?.click();
}
export function renderRequestDetail(r: NetworkRequestInfo): void {
  if (!reqDetailEl) return;
  const kids: HTMLElement[] = [];
  const head = document.createElement('div');
  head.className = 'req-head';
  const mb = document.createElement('span');
  mb.className = 'req-badge method m-' + r.method.toLowerCase();
  mb.textContent = r.method;
  head.appendChild(mb);
  if (reqTypeLabel(r.type, r.mimeType)) { const k = document.createElement('span'); k.className = 'req-badge kind'; k.textContent = reqTypeLabel(r.type, r.mimeType); head.appendChild(k); }
  const hu = document.createElement('span');
  hu.className = 'req-head-url';
  hu.textContent = r.url;
  head.appendChild(hu);
  if (r.status) { const st = document.createElement('span'); st.className = 'req-badge status s' + String(r.status)[0]; st.textContent = String(r.status); head.appendChild(st); }
  kids.push(head);
  // 2026-12-06 同花顺：翻回看过的一页（max-age=60 之内），浏览器直接拿缓存里的返回：请求没发出去，所以字段里没有 Cookie
  if (r.cached) kids.push(provLine('warn', '这次的返回是浏览器缓存里的：请求没有发到服务器，也没带 Cookie' + (callRec.active ? '' : '。记录加密调用时浏览器不用缓存，那时让页面再发的请求会真的发出去')));
  // 2026-12-02 路线第 2 项：请求里的字段，点一个看是哪里写的
  const fields = renderRequestFields(r);
  kids.push(fields);
  const extra = cookieParts(r);
  kids.push(...extra);
  // 2026-12-03 路线第 8 项：返回内容，看不懂时用页面里的解密函数解一次
  const response = renderResponseSection(r);
  kids.push(response);
  detailParts = { r, fields, extra, next: response };
  const stack = reqSection('调用栈', '点一帧在还原后代码里定位；「Sources」在源代码面板里打开这一行，在那里下断点，下次发这个请求时停下，插件会解码那个函数', r.frames.length || undefined);
  kids.push(stack.box);
  // 重定向之后浏览器跟着发的：调用栈是重定向之前那一次的
  const redirFrom = redirectOf.get(r);
  if (redirFrom && r.redirectFrom) stack.body.appendChild(provLine('info', '服务器把 ' + shortReqUrl(redirFrom.url) + ' 重定向（' + r.redirectFrom.status + '）到这里，这一次是浏览器跟着发的' + (r.frames.length ? '：下面是重定向之前那一次的调用栈' : '')));
  if (r.frames.length === 0) {
    stack.body.appendChild(provLine('info muted', '没有调用栈：不是页面脚本发出的，或在点「连接」之前就发出了'));
    reqDetailEl.replaceChildren(...kids);
    return;
  }
  const stackKids: HTMLElement[] = [];
  const biz = r.frames.findIndex((fr) => !!fr.url && !LIB_URL.test(fr.url));
  r.frames.forEach((fr, i) => {
    if (fr.async) {
      const a = document.createElement('div');
      a.className = 'req-async';
      a.textContent = '—— 异步（' + fr.async + '）之前 ——';
      stackKids.push(a);
    }
    const row = document.createElement('div');
    row.className = 'req-frame';
    const tags: [string, string][] = [];
    if (i === 0) tags.push(['发出请求', 'req-tag']);
    if (i === biz) tags.push(['业务代码', 'req-tag']);
    if (fr.url && LIB_URL.test(fr.url)) tags.push(['库', 'req-tag lib']);
    for (const [t, c] of tags) { const sp = document.createElement('span'); sp.className = c; sp.textContent = t; row.appendChild(sp); }
    const fn = document.createElement('span');
    fn.className = 'req-fn';
    fn.textContent = fr.functionName || '(匿名)';
    const loc = document.createElement('span');
    loc.className = 'req-loc';
    loc.textContent = (fr.url ? shortUrl(fr.url) : 'VM' + fr.scriptId) + ':' + (fr.lineNumber + 1) + ':' + (fr.columnNumber + 1);
    loc.title = fr.url;
    row.append(fn, loc);
    row.title = '在还原后代码里定位这一行';
    row.addEventListener('click', () => {
      void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
        if (why) { setStatus('定位请求的调用栈：' + why); rtLog('info', '定位请求的调用栈：' + why); }
      });
    });
    if (fr.url) {
      const src = document.createElement('button');
      src.className = 'btn btn-sm req-src';
      src.textContent = 'Sources';
      src.title = '在 DevTools 的源代码面板里打开这一行（在那里下断点）';
      src.addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.devtools.panels.openResource(fr.url, fr.lineNumber, fr.columnNumber, () => setStatus('已在「源代码」面板打开 ' + shortUrl(fr.url) + ':' + (fr.lineNumber + 1) + '，可以在这里下断点'));
      });
      row.appendChild(src);
    }
    stackKids.push(row);
  });
  stack.body.append(...stackKids);
  reqDetailEl.replaceChildren(...kids);
}
