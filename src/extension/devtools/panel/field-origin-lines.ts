/**
 * 字段来源的几种结论：UUID、Cookie、RSA、现成的值
 */
import { requestLabel, type WireField } from '../../../core/semantic-names.js';
import { type FieldWriter } from '../../../core/field-writers.js';
import { valueShape } from '../../../core/field-verdict.js';
import { type EnvelopeScript } from '../../../core/custom-envelope.js';
import { groupAlgorithmDetails } from '../algorithm-card.js';
import { uuidFits, uuidLayoutAfter, uuidLayoutText, uuidHowText, uuidKindText, uuidTitle, type UuidSource, type UuidGen, type UuidLayout } from '../../../core/uuid-detect.js';
import { jsonpCallback } from '../../../core/request-secrets.js';
import { bodyFacts } from '../../../core/body-facts.js';
import { rsaPublicPem } from '../../../core/rsa-key.js';
import type { RsaVerdict } from '../../../core/rsa-check.js';
import { decodeOnly } from '../../../core/cipher-search.js';
import { type FieldScan } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { Script } from './types.js';
import { pageName, shortUrl } from './text.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { discoveredScripts, isInlineScript, pageLine, scripts } from './script-store.js';
import { retiredScriptIds, unlistedScripts } from './decoder-list.js';
import { type ParamRow, paramBox, provClick, provEvidence, provHead, provLine, provLink } from './detail-lines.js';
import { localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { codeKey } from './decrypt-sites.js';
import { ONE_SCRIPT_MAX } from './recording-store.js';
import { pastLoads } from './rounds.js';
import { EMPTY_DIGESTS, type FieldOrigin, SERVER_HTML, SERVER_HTML_NOTE, type UuidAt, bodyRsaOf, carries, contentTypeOf, digestHexLayout, digestVectorsOf, frameScriptOffset, jsonpOfUrl, keptIn, liveHtmlHit, pageDocuments, rsaSized, rsaTied, serverGave, urlCarries, uuidGenNamed, wireFieldsOf, writersBy } from './field-origin.js';
import { fieldHistory, jsonpEarlier, rememberServerGave, requests, siteOfLoad } from './requests.js';
import { scriptLabel } from './native-calls.js';
import { codeSpot } from './code-links.js';

/**
 * 2026-12-08 用户（birdreport）：「RSA 公钥密文不要尝试私钥解密，明确写“公钥加密，无明文”」。点「(正文)」、没有记录到加密它的调用时：
 * 像不像用页面脚本里写着的 RSA 密钥加密的（公钥加密的没有私钥解不开；页面里有对得上的私钥的，页面自己解得开，不这么说）。
 * 2026-12-17 用户（截图圈出请求详情里的「请求体」一节：Content-Type、长度、写法、正文）：「不要单独显示请求体」。那一节没有了，这几行挪到点「(正文)」的结果里
 */
export async function bodyRsaLines(r: NetworkRequestInfo): Promise<HTMLElement[]> {
  if (r.postData === undefined || r.postDataTruncated) return [];
  const facts = bodyFacts(r.postData, contentTypeOf(r));
  if ((facts.kind !== 'value' && facts.kind !== 'binary') || !rsaSized(facts)) return [];
  const hit = await bodyRsaOf(r, facts.bytes!).catch(() => null);
  if (!hit || !rsaTied(r, hit.sc)) return [];
  const { sc, key, blocks } = hit, spot = codeSpot(sc, sc.source, key.start, false);
  return [provLink('info', '像 RSA 加密的密文：' + facts.bytes!.length + ' 个字节正好是 ' + (blocks > 1 ? blocks + ' 段 ' : '') + key.bits + ' 位 RSA 的密文；' + spot.text + '写着一把 ' + key.bits + ' 位的 RSA ' + (key.kind === 'public' ? '公钥' : '私钥') + '（点这里定位）', '在代码里定位这把密钥', spot.jump),
    provEvidence('依据：解码后的字节数是这把密钥的模长（' + ((key.bits + 7) >> 3) + ' 个字节）的整数倍，每一段按整数都比它的模小；随机的字节也常常这样，所以只说像'),
    ...(key.kind === 'public' ? [provHead('info', '明文', '公钥加密，无明文', { hint: '公钥加密的密文只有私钥解得开，插件不试着解；请求里也没有它的明文' })] : [])];
}
/**
 * 不用找写入位置就能确定的来源，先查（快，点开字段马上有结果）：与别的字段相同（只是事实）；原样写在脚本里、页面的 HTML 里；
 * 原样出现在更早的返回内容里。settled：来源已经确定，lines 里是结论。返回 null：用户已经点了别的字段
 */
export async function fieldOriginLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<FieldOrigin | null> {
  const out: HTMLElement[] = [];
  const v = f.value;
  const res: FieldOrigin = { lines: out, settled: false, looked: 0, pageDocs: 0, otherScripts: 0 };
  const settled = (): FieldOrigin => { res.settled = true; return res; };
  // ① 与这次请求里别的字段相同的：写在上面「怎么变」那里了（见 sameValueText），它是怎么来的接着查
  // 空的值（易盾的 token=）：没有可算的
  if (!v.trim()) {
    out.push(provHead('ok', '加密方式', '没有加密：这个字段是空的'));
    res.final = true;
    return settled();
  }
  // 2026-12-06 易盾报告：JSONP 的回调名（callback=__JSONP_x_3）。返回内容开头调用的就是这个函数：页面起的名字，不是加密
  const jp = f.where === 'query' ? jsonpOfUrl(r.url) : null;
  if (jp && f.path === jp.param && v === jp.name) {
    out.push(provHead('ok', '加密方式', '没有加密，是 JSONP 的回调函数名'));
    out.push(provLine('info', '这个请求的返回内容是一段脚本，开头调用的就是 ' + jp.name + '(…)：页面先定义这个函数，再用它接收返回的数据'));
    // 名字是 JSONP 库每次现起的；写入位置那几行只会是别的脚本里叫 callback 的键（易盾页面上是 DATracker 的）
    res.final = true;
    return settled();
  }
  // JWT：头部和载荷只是 Base64 编码，直接解出来；签名算法写在头部里（这些是值自己写明的，不是推测）
  const jwt = valueShape(v).jwt;
  if (jwt) {
    out.push(provLine('ok', '这是 JWT。头部和载荷只是 Base64 编码，没有加密；头部写明的签名算法是 ' + (jwt.alg || '（没写）') + (jwt.algName ? '（' + jwt.algName + '）' : '') + '，签名 ' + jwt.sig.length + ' 个字节'));
    out.push(provLine('info', '头部：'));
    out.push(bodyBlock(jwt.header, { plain: true }));
    out.push(provLine('info', '载荷：'));
    out.push(bodyBlock(jwt.payload, { plain: true }));
  } else {
    // 只是编码（十六进制、Base64，可能还压缩过），解开就是读得通的文本：没有加密
    const dec = decodeOnly(v);
    if (dec && (dec.text.trim().length >= 16 || /^[[{]/.test(dec.text.trim()))) {
      out.push(provHead('ok', '加密方式', '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
      out.push(bodyBlock(dec.text, { plain: true }));
      res.encoded = dec.text;
      return settled();
    }
  }
  // 短的值要带着引号才算（8 来个字符的串在几 MB 的代码、返回内容里可能碰巧出现）
  const inCode = (code: string): number => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || (/["'`]/.test(code[at - 1] ?? '') && /["'`\\]/.test(code[at + v.length] ?? ''))) return at;
    }
    return -1;
  };
  // ② 原样写在脚本里、写在页面的 HTML 里：不是这次请求算出来的
  if (v.length >= 8) {
    // 这个值前后的一小段原文（依据）
    const around = (code: string, at: number): string => ((at > 60 ? '…' : '') + code.slice(Math.max(0, at - 60), at) + (v.length > 48 ? v.slice(0, 48) + '…' : v) + code.slice(at + v.length, at + v.length + 24) + (at + v.length + 24 < code.length ? '…' : '')).replace(/\s+/g, ' ');
    const lineOf = (code: string, at: number): number => code.slice(0, at).split('\n').length;
    for (const sc of scripts) {
      // 这次请求自己的返回内容（JSONP）给不出它的参数；地址里带着这个值的脚本是把它原样带回来的
      if (sc.url === r.url || urlCarries(sc.url, v)) continue;
      const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc);
      const at = inCode(sc.source);
      const rat = at < 0 && restored ? inCode(sc.recovered as string) : -1;
      if (at < 0 && rat < 0) continue;
      const spot = at >= 0 ? codeSpot(sc, sc.source, at, false) : codeSpot(sc, sc.recovered as string, rat, true);
      // 2026-12-06 易盾报告：getconf 的 JSONP 返回内容也在脚本列表里，dt 原来写成「写死在脚本里的常量」。JSONP 的返回内容是服务器给的数据
      if (at >= 0 && jsonpCallback(sc.url, sc.source)) {
        // 那次 JSONP 请求要在这次之前（之后的返回内容里有这个值，可能是把它原样带回来）
        if (!jsonpEarlier(sc.url, r, v)) continue;
        out.push(provClick(provHead('ok', '加密方式', '页面没有算，是更早的返回内容给的（' + requestLabel({ method: 'GET', url: sc.url }) + ' 的 JSONP 返回内容，点这里定位）'), '在返回内容里定位这个值', spot.jump));
        out.push(provEvidence('这个值原样出现在那次 JSONP 请求的返回内容里：是服务器给的，页面原样带上'));
        return settled();
      }
      // 2026-12-15：内联脚本、eval 出来的脚本现在也会进列表（用到时才加）：和下面不在列表里时写得一样（点了能定位）
      if (at >= 0 && (isInlineScript(sc) || !sc.url)) {
        const inline = isInlineScript(sc);
        out.push(provClick(provHead('ok', '加密方式', inline ? SERVER_HTML + '的内联脚本里（' + pageName(sc.url) + ' 第 ' + pageLine(sc, lineOf(sc.source, at)) + ' 行）'
          : '页面没有算，是页面运行时生成的一段脚本里写着的（eval 或 new Function 的代码）'), '在代码里定位这个值', spot.jump));
        out.push(provLine('info', '原文：' + around(sc.source, at)));
        if (inline) out.push(provEvidence(SERVER_HTML_NOTE));
        return settled();
      }
      out.push(spot.follow(provClick(provHead('ok', '加密方式', '页面没有算，是写死在脚本里的常量（' + spot.text + '，点这里定位）'), '在代码里定位这个值', spot.jump)));
      return settled();
    }
    // 不在「文件」列表里的脚本：页面 HTML 里的内联脚本（服务器生成页面时写进去的值常在这里，例如 window.xxx = '…'）、运行时生成的脚本
    for (const d of discoveredScripts.values()) {
      if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
      if (d.url && (d.url === r.url || urlCarries(d.url, v))) continue;
      res.otherScripts++;
      const at = inCode(d.source);
      if (at < 0) continue;
      if (d.url && jsonpCallback(d.url, d.source)) {
        if (!jsonpEarlier(d.url, r, v)) continue;
        out.push(provHead('ok', '加密方式', '页面没有算，是更早的返回内容给的（' + requestLabel({ method: 'GET', url: d.url }) + '，JSONP）'));
        out.push(provEvidence('这个值原样出现在那次 JSONP 请求的返回内容里：是服务器给的，页面原样带上'));
        return settled();
      }
      const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
      // 2026-12-05 用户：「页面没有算，是页面 HTML 里的内联脚本写着的」写简单一点，直接写服务器生成页面时写进 HTML 的内联脚本里
      out.push(provHead('ok', '加密方式', inline ? SERVER_HTML + '的内联脚本里（' + pageName(d.url) + ' 第 ' + (d.startLine + lineOf(d.source, at)) + ' 行）'
        : '页面没有算，是' + (d.url ? '脚本 ' + shortUrl(d.url) + ' 里写着的（第 ' + lineOf(d.source, at) + ' 行；这个脚本不在「文件」列表里）' : '页面运行时生成的一段脚本里写着的（eval 或 new Function 的代码）')));
      out.push(provLine('info', '原文：' + around(d.source, at)));
      if (inline) out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
    // 页面的 HTML（不只是内联脚本：meta、隐藏的表单项、标签上的属性）
    progress('正在核对「' + f.path + '」的加密方式：看它是不是写在页面的 HTML 里…');
    const docs = await pageDocuments();
    if (!alive()) return null;
    res.pageDocs = docs.length;
    for (const d of docs) {
      if (d.live) {
        const hit = liveHtmlHit(d.content, inCode);
        if (!hit) continue;
        out.push(provHead('ok', '加密方式', SERVER_HTML + '的' + hit.where + '里（' + pageName(d.url) + '）'));
        out.push(provLine('info', '原文：' + around(hit.code, hit.at)));
        // 2026-12-05 用户：「页面 HTML 的原文浏览器没有留下……所以没有原文的行号」这句话不用说
        out.push(provEvidence(SERVER_HTML_NOTE));
        return settled();
      }
      const at = inCode(d.content);
      if (at < 0) continue;
      out.push(provHead('ok', '加密方式', SERVER_HTML + '里（' + pageName(d.url) + ' 第 ' + lineOf(d.content, at) + ' 行）'));
      out.push(provLine('info', '原文：' + around(d.content, at)));
      out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
  }
  // ③ 原样出现在更早的返回内容里：服务器给的。空输入的摘要不算（e3b0c442…是空正文的 SHA-256，页面自己算；d41d8cd9…是空文件的 ETag，
  // 对象存储的列表返回里到处都是；9d 复核 S1）
  if (v.length >= 8 && session.manualPanel && !EMPTY_DIGESTS.has(v.toLowerCase()) && !EMPTY_DIGESTS.has(v)) {
    progress('正在核对「' + f.path + '」的加密方式：看它是不是更早的返回内容里给的…');
    const t0 = Date.now();
    const plainish = (x: NetworkRequestInfo): boolean => !/^(image|font|media|stylesheet)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? '');
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && plainish(x)).slice(-30).reverse();
    // 刷新前那次页面加载里的（2026-12-07 93，酷狗刷新后的 dfid：注册设备的 POST 只在第一次加载时发，之后从 Cookie kg_dfid 读）。
    // 浏览器多半已经不给那次的返回内容了，取不到就跳过
    const before = (pastLoads[pastLoads.length - 1] ?? []).filter(plainish).slice(-30).reverse();
    for (const [x, prior] of [...earlier.map((x) => [x, false] as const), ...before.map((x) => [x, true] as const)]) {
      if (Date.now() - t0 > 2500) break;
      if (carries(x, v)) continue;
      const got = await session.manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ('error' in got || got.base64Encoded) continue;
      res.looked++;
      if (inCode(got.body) < 0) continue;
      const label = requestLabel({ method: x.method, url: x.url });
      rememberServerGave(v, label, r);
      out.push(provHead('ok', '加密方式', '页面没有算，是' + (prior ? '刷新前那次页面加载里' : '') + '更早的返回内容给的（' + label + '）' + keptIn(r, f)));
      out.push(provEvidence('这个值原样出现在那次的返回内容里：是服务器给的，页面原样带上'));
      return settled();
    }
    // 刷新前点这个字段时已经查到是哪次返回内容给的：这次页面加载没有再发那个请求，值是存着读出来的。
    // 只认同一个网站、而且刷新前的请求里确实带过这个值的（9d 复核 S1）
    const g = serverGave.get(siteOfLoad(r) + ' ' + v);
    if (g && g.load !== session.pageLoadId && fieldHistory(r, f).prev.some((l) => l.includes(v))) {
      out.push(provHead('ok', '加密方式', '页面没有算，是刷新前那次页面加载里更早的返回内容给的（' + g.label + '）' + keptIn(r, f)));
      out.push(provEvidence('刷新前点这个字段时，这个值原样出现在那次的返回内容里；这次页面加载没有再发那个请求，是存着读出来的'));
      return settled();
    }
  }
  return res;
}
/**
 * 2026-12-05 用户（birdreport 的请求头 requestid）：「这个是UUID，插件没有问题能找到加密位置，就是我说一下这个是UUID你看看，
 * 让插件认识一下以后就说是UUID」。
 * 写进去的值是认得出的 UUID 生成函数给的（uuid-detect.ts：顺着变量、函数调用找到它），同一接口里这个字段的每一个值都符合它生成的格式：
 * 就是 UUID（随机的），不当摘要重算、不当密文解。返回空数组：不是；null：用户已经点了别的字段
 */
export async function uuidVerdictLines(r: NetworkRequestInfo, f: WireField, prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  const v = f.value.trim();
  // 只有 32 个十六进制字符（可以带连字符）的值可能是 UUID：别的不用去看代码
  // 随机 UUID 再取摘要的（md5(uuid())）：摘要输出的长度（MD5 32 个、SHA-1 40 个、SHA-224 56 个、SHA-256 / SM3 64 个、SHA-512 128 个）
  if (!/^[0-9a-fA-F-]+$/.test(v) || ![32, 40, 56, 64, 128].includes(v.replace(/-/g, '').length)) return [];
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = [...new Set([v, ...requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value.trim()))])];
  for (const p of prepared.slice(0, 8)) {
    if (!p.writers.length) continue;
    progress('正在核对「' + f.path + '」的加密方式：看写进去的值是不是生成 UUID 的函数给的…');
    const got = await localTry<UuidSource[]>({ job: 'uuid-sources', code: p.code, offsets: p.writers.slice(0, 12).map((w) => w.start) }, 'field', '加密方式核对：在 ' + shortUrl(p.sc.url) + ' 里找生成 UUID 的函数出错');
    if (!alive()) return null;
    for (const s of got ?? []) {
      let gen = s.gen;
      let at: UuidAt = { sc: p.sc, code: p.code, restored: p.restored };
      if (!gen && s.unresolved) {
        const other = await uuidGenNamed(s.unresolved, p.sc, alive);
        if (!alive()) return null;
        if (other) { gen = other.gen; at = other.at; }
      }
      if (!gen) continue;
      // 生成的 UUID 又取了摘要：按摘要的输出（再转大小写的按转了之后的）核对
      if (s.hash) {
        const hashed = uuidLayoutAfter(digestHexLayout(s.hash.algo), s.transforms);
        if (hashed.length === null || !vals.every((x) => uuidFits(x, hashed))) continue;
        return hashedUuidLines(f, gen, s.hash, s, hashed, at, { sc: p.sc, code: p.code, restored: p.restored }, vals.length, alive);
      }
      // 生成之后又转了大小写、去掉了连字符的，按处理之后的格式核对；有一个值不符合就不是它直接给的
      const layout = uuidLayoutAfter(gen.layout, s.transforms);
      if (vals.every((x) => uuidFits(x, layout))) return uuidLines(gen, s, layout, at, vals.length);
    }
  }
  return [];
}
/**
 * 2026-12-06 用户（kugou：「mid 就是 kg_mid cookie 的值；如果没有 kg_mid，会先生成一个随机 GUID，再计算 MD5(GUID)，把它写入 kg_mid；
 * uuid 直接等于 mid」「这个插件好像没有显示」）。getKgMid 里 n = d.Guid()（随机 UUID），写进 Cookie kg_mid 的是 d.Md5(n)：
 * 值是 32 个十六进制字符，输入是随机的，重算不出来，原来写「不确定」。认出「随机 UUID 再取摘要」（uuid-detect.ts 的 hash）：
 * 加密方式写摘要算法和随机生成，生成 UUID 的函数、取摘要的函数（在页面里用固定输入核对过的写结果）、写之前先读同名 Cookie 的那一处都能点了定位
 */
async function hashedUuidLines(f: WireField, g: UuidGen, h: NonNullable<UuidSource['hash']>, s: UuidSource, layout: UuidLayout, at: UuidAt, hashAt: UuidAt, n: number, alive: () => boolean): Promise<HTMLElement[] | null> {
  // 取摘要的函数在页面里用固定输入 "abc" 核对的结果（与通用核对那几行是同一个结果，核对过的不再调）。
  // 核对是在原文上认的函数，位置是原文的偏移：h.fn 是还原后的代码里的位置时只按名字对
  const vectors = await digestVectorsOf(hashAt.sc);
  if (!alive()) return null;
  const cv = vectors.find((x) => x.result !== 'failed' && (x.label === h.name || (!hashAt.restored && !!h.fn && x.at >= h.fn.start - 64 && x.at <= h.fn.end)));
  const algo = cv?.result === 'different' ? '改过的 ' + h.algo : h.algo;
  const spot = codeSpot(at.sc, at.code, g.start, at.restored);
  const who = g.name || (g.how === 'randomUUID' ? 'crypto.randomUUID()' : '写入位置这里的代码');
  const out: HTMLElement[] = [
    provHead('ok', '加密方式', algo + '（输入是随机生成的 UUID）'),
    spot.follow(provLink('info', '生成 UUID 的是 ' + who + '（' + spot.text + '，点这里定位）' + (s.steps.length ? '：' + s.steps.join('，') : ''), '在代码里定位生成它的函数', spot.jump)),
  ];
  if (h.fn) {
    const hs = codeSpot(hashAt.sc, hashAt.code, h.fn.start, hashAt.restored);
    out.push(hs.follow(provLink('info', '取 ' + h.algo + ' 的是 ' + h.name + '（' + hs.text + '，点这里定位）'
      + (cv ? '：在页面里用固定输入 "abc" 核对过，' + (cv.result === 'standard' ? '与标准 ' + cv.algo + ' 相同' : '结果与标准 ' + cv.algo + ' 不同') : ''), '在代码里定位这个函数', hs.jump)));
  }
  if (s.cookieRead && f.where === 'cookie') {
    const rs = codeSpot(hashAt.sc, hashAt.code, s.cookieRead.start, hashAt.restored);
    // 条件原样写出来（d.IsEmpty(e)），不猜它是不是「为空」
    const cond = hashAt.code.slice(s.cookieRead.test.start, s.cookieRead.test.end).replace(/\s+/g, ' ');
    const test = cond.length <= 80 ? cond : cond.slice(0, 77) + '…';
    out.push(rs.follow(provLink('info', '写这个 Cookie 之前先读了它（' + rs.text + '，点这里定位），只在 if (' + test + ') ' + (s.cookieRead.branch === 'then' ? '成立' : '不成立') + '时生成、写入；其余时候用读到的值',
      '在代码里定位读它的地方', rs.jump)));
  }
  // 取摘要之前对 UUID 做过的处理（md5(uuid().replace(/-/g, ''))）：照实写，摘要的输入是处理后的
  const inner = (h.inner ?? []).map((x) => (x === 'strip-dashes' ? '去掉连字符' : x === 'upper' ? '转成大写' : '转成小写'));
  out.push(provEvidence('依据：' + uuidHowText(g) + (inner.length ? '，' + inner.join('、') : '') + '，再用 ' + h.name + ' 取 ' + h.algo + '。' + (n > 1 ? '同一接口的 ' + n + ' 个值都符合' : '这个值符合') + ' ' + h.algo + ' 的输出：' + uuidLayoutText(layout)));
  out.push(provEvidence('它是随机生成的，不由请求里的别的值算出来' + (s.cookieRead ? '' : '：每次生成都不一样')));
  if (cv?.result === 'different') groupAlgorithmDetails(out, 1, '自定义摘要的输入与来源');
  return out;
}
/**
 * 2026-12-06 kugou：请求参数 mid、uuid 与 Cookie kg_mid 是同一个值（随机 UUID 的 MD5，存在 Cookie 里，页面读出来带上）。
 * 字段自己的写入位置认不出（getKgMid 先读 Cookie，没有才生成）时：这个值与一个 Cookie 完全相同、那个 Cookie 的写入认得出是怎么来的，
 * 结论照搬那个 Cookie 的，并写明是同一个值。只看 Cookie（存着的值），不看别的请求参数（免得互相引用）
 */
export async function cookieTwinLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  if (f.where === 'cookie' || f.value.length < 16) return [];
  for (const c of wireFieldsOf(r).filter((g) => g.where === 'cookie' && g.value === f.value).slice(0, 2)) {
    const prep: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[] = [];
    for (const sc of scripts.filter((x) => x.source.length <= 3_000_000 && x.source.includes(c.field)).slice(0, 8)) {
      // 点过这个 Cookie 的，原文里的写入位置已经有了（与字段溯源同一个键）
      const wk = codeKey(sc, false, sc.source) + ':cookie:' + c.field;
      let ws = writersBy.get(wk);
      if (!ws) {
        progress('正在核对「' + f.path + '」：它与 Cookie ' + c.field + ' 的值相同，看 ' + shortUrl(sc.url) + ' 里写这个 Cookie 的地方…');
        const scan = await localTry<FieldScan>({ job: 'field-scan', code: sc.source, field: c.field, header: false, cookie: true }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找写 Cookie ' + c.field + ' 的地方出错');
        if (!alive()) return null;
        ws = scan?.writers ?? undefined;
      }
      if (ws?.length) prep.push({ sc, restored: false, code: sc.source, writers: ws });
    }
    if (!prep.length) continue;
    const lines = await uuidVerdictLines(r, c, prep, alive, progress);
    if (lines === null) return null;
    if (!lines.length) continue;
    const [head, ...rest] = lines;
    return [head, provLine('info', '这个值就是 Cookie ' + c.field + ' 的值（完全相同），下面是这个 Cookie 是怎么来的'), ...rest];
  }
  return [];
}
/** UUID 的结论：加密方式、生成它的函数（点了定位）、依据（怎么生成的、线上的值符合它生成的格式）、它是随机的 */
function uuidLines(g: UuidGen, s: UuidSource, layout: UuidLayout, at: UuidAt, n: number): HTMLElement[] {
  const spot = codeSpot(at.sc, at.code, g.start, at.restored);
  const who = g.name || (g.how === 'randomUUID' ? 'crypto.randomUUID()' : '写入位置这里的代码');
  const tr = s.transforms.map((x) => (x === 'upper' ? '转成大写' : x === 'lower' ? '转成小写' : '去掉连字符'));
  return [
    provHead('ok', '加密方式', uuidTitle(g, s.transforms)),
    spot.follow(provLink('info', '生成它的是 ' + who + '（' + spot.text + '，点这里定位）' + (s.steps.length ? '：' + s.steps.join('，') : ''), '在代码里定位生成它的函数', spot.jump)),
    // randomUUID、uuid 库的写法本身已经说了是第 4 版，不再重复
    provEvidence('依据：' + uuidHowText(g) + (g.how === 'randomUUID' || g.how === 'bytes' ? '' : '——' + uuidKindText(g)) + (tr.length ? '；生成之后又' + tr.join('、') : '') + '。'
      + (n > 1 ? '同一接口的 ' + n + ' 个值都符合' : '这个值符合') + '这个格式：' + uuidLayoutText(layout)),
    ...(g.random ? [provEvidence('它是随机生成的，不由请求里的别的值算出来：每次请求都不一样')] : []),
  ];
}
/** 自定义字母表 Base64 JSON 封套（如 x-s）分析用的脚本池：原文为准（还原后的代码可能改过变量名，不好核对原文位置） */
export function envelopeScriptsFor(prepared: { sc: Script }[]): EnvelopeScript[] {
  const out: EnvelopeScript[] = [];
  const seen = new Set<string>();
  const add = (sc: Script): void => {
    if (!sc.source || sc.source.length > 4_000_000) return;
    const key = (sc.url || '') + '|' + sc.source.length;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ code: sc.source, label: scriptLabel(sc), ...(sc.url ? { url: sc.url } : {}) });
  };
  for (const p of prepared) add(p.sc);
  for (const sc of scripts) add(sc);
  if (session.rtStatus === 'connected') for (const sc of unlistedScripts(true)) add(sc);
  return out;
}
/**
 * RSA：记录到的一次模幂在本地用大整数重算核对过了，请求里的值就是它的返回值。
 * 写算法和填充、模和指数、明文、公钥写在哪（脚本的字面量里、更早的返回内容里）、依据。返回 null：用户已经点了别的字段
 */
export async function rsaLines(rsa: RsaVerdict, c: CallRecordRow, r: NetworkRequestInfo, when: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const out: HTMLElement[] = [];
  const pad = rsa.padding;
  const e = BigInt('0x' + rsa.e);
  const eBits = e.toString(2).length;
  // 指数和模差不多长：用的是私钥指数
  const priv = eBits > 64 || pad.kind === 'pkcs1-sig';
  const padText = pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5 填充' : pad.kind === 'oaep' ? 'OAEP 填充（' + pad.hash + '，标签为空）' : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充' + (pad.digest ? '（摘要是 ' + pad.digest + '）' : '') : '无填充';
  // 2026-12-18 用户（lark 登录页的 password）：标题写成「RSA 公钥加密，无填充（1024 位，e=65537）」：位数、公钥指数跟在填充后面（私钥运算的指数不是公钥，只写位数）
  const size = '（' + rsa.bits + ' 位' + (!priv && eBits <= 53 ? '，e=' + String(Number(e)) : '') + '）';
  out.push(pad.kind === 'unknown'
    ? provHead('warn', '加密方式', 'RSA ' + (priv ? '私钥运算' : '公钥加密') + '，填充不确定' + size)
    : provHead('ok', '加密方式', 'RSA ' + (priv ? '私钥运算（签名）' : '公钥加密') + '，' + padText + size + (rsa.reversed ? '（不是标准的：明文是倒过来放进去的）' : pad.kind === 'none' ? '' : '（标准的）'),
      pad.kind === 'none' ? { hint: '明文的字节直接当整数，没有补任何字节' } : {}));
  if (pad.kind === 'unknown') out.push(provEvidence('模幂是确定的（见下面的依据）；底数按模的长度写开，对不上 PKCS#1 v1.5、OAEP（SHA-1 / SHA-256，空标签），也不是直接的明文：填充是页面自己的，或用了别的摘要、带标签的 OAEP'));
  const detailAt = out.length;
  out.push(provLine(rsa.reversed ? 'info arith-equation' : 'info', '这个值 = 底数^e mod n，写成 ' + rsa.output));
  // 2026-12-07 用户：要加密的明文、模、指数放进一个框（和 AES 的密钥框一样）
  const rsaRows: ParamRow[] = [];
  if (pad.kind !== 'unknown') {
    const t = rsa.text;
    rsaRows.push({ k: pad.kind === 'pkcs1-sig' ? '填充里的内容' : '明文', v: t ?? rsa.hex, m: (t !== null ? t.length + ' 个字符' : rsa.hex.length / 2 + ' 个字节，十六进制')
      + (pad.kind === 'pkcs1-sig' && pad.digest ? ' · ' + pad.digest + ' 摘要' : '') + (rsa.reversed ? ' · 填充里是倒着放的，这里已经正过来' : '') });
  }
  rsaRows.push({ k: '模 n', v: rsa.n, m: rsa.bits + ' 位，十六进制' });
  rsaRows.push({ k: '指数 e', v: eBits <= 53 ? String(Number(e)) : rsa.e, m: eBits <= 53 ? '十六进制 0x' + rsa.e : eBits + ' 位，十六进制' });
  // 2026-12-08 用户（passport.fang.com：公钥是更早的返回内容给的十六进制模、指数，原来只写了来源）：「和明文、指数、模这些放一块，写成PEM」。
  // 公钥加密的都写：写在脚本里的、返回内容给的、运行时拼的都一样，只用上面的模和指数（私钥运算的指数不是公钥，不写）
  if (!priv) rsaRows.push({ k: '公钥', v: rsaPublicPem(BigInt('0x' + rsa.n), e), m: 'PEM（SPKI），由上面的模 n、指数 e 写成', pre: true });
  out.push(paramBox(rsaRows));
  if (rsa.reversed) groupAlgorithmDetails(out, detailAt, '非标准排列');
  // 公钥（模）写在哪：调用栈上的脚本先找，再找别的脚本，再找更早的返回内容
  const onStack = c.frames.map((fr) => frameScriptOffset(fr)?.sc).filter((x): x is Script => !!x);
  const order = [...new Set([...onStack, ...scripts])].filter((sc) => sc.source.length <= ONE_SCRIPT_MAX).slice(0, 40);
  let keyLine: HTMLElement | null = null;
  for (const sc of order) {
    const spot = await localTry<{ start: number; end: number; how: 'der' | 'hex' } | null>({ job: 'rsa-key-spot', code: sc.source, n: rsa.n }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找公钥出错');
    if (!alive()) return null;
    if (!spot) continue;
    const at = codeSpot(sc, sc.source, spot.start, false);
    keyLine = provLink('info', '公钥：写在 ' + at.text + ' 的字面量里（' + (spot.how === 'der' ? 'Base64 的公钥，解开后里面的模' : '十六进制的模，') + '与记录到的模相同；点这里定位）', '在代码里定位这个字面量', at.jump);
    break;
  }
  if (!keyLine && session.manualPanel) {
    const t0 = Date.now();
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && !/^(image|font|media|stylesheet|script)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? '')).slice(-30).reverse();
    for (const x of earlier) {
      if (Date.now() - t0 > 2500) break;
      const got = await session.manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ('error' in got || got.base64Encoded || got.body.length > 3_000_000) continue;
      const spot = await localTry<{ start: number; end: number; how: 'der' | 'hex' } | null>({ job: 'rsa-key-spot', code: got.body, n: rsa.n }, 'field', '加密方式核对：在返回内容里找公钥出错');
      if (!alive()) return null;
      if (spot) { keyLine = provLine('info', '公钥：是更早的返回内容给的（' + requestLabel({ method: x.method, url: x.url }) + '；' + (spot.how === 'der' ? '里面 Base64 的公钥解开后的模' : '里面十六进制的模') + '与记录到的模相同）'); break; }
    }
  }
  out.push(keyLine ?? provLine('info', '公钥：脚本的字面量和更早的返回内容里都没找到这个模（是运行时拼出来或算出来的）'));
  const shape = pad.kind === 'pkcs1-enc' ? '底数按模的长度写开是 00 02 + ' + pad.random + ' 个非零的随机字节 + 00 + 明文'
    : pad.kind === 'pkcs1-sig' ? '底数按模的长度写开是 00 01 + ' + pad.fill + ' 个 FF + 00 + 内容'
    : pad.kind === 'oaep' ? '底数按 OAEP 用 MGF1（' + pad.hash + '）解开，数据块开头是空标签的 ' + pad.hash + ' 摘要，后面是 00…01 + 明文'
    : pad.kind === 'none' ? '底数的字节直接就是明文' : '';
  out.push(provEvidence('依据：' + when + '页面调用了 ' + c.label + '。记录到的底数（' + rsa.names.base + '）、指数（' + rsa.names.e + '）、模（' + rsa.names.n + '）在本地用大整数重算 底数^e mod n，结果与它的返回值相同；返回值写成 ' + rsa.output + ' 就是这个值'
    + (shape ? '；' + shape : '') + (pad.kind === 'pkcs1-enc' || pad.kind === 'oaep' ? '。同样的明文每次的值都不同，是因为填充里有随机字节' : '')));
  return out;
}
