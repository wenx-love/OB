/**
 * 「返回内容本地解密」「加密字段核对」里重的纯计算，按任务分开：解析脚本找加密 / 解密的调用和它们附近的字面量、
 * 在本地试密钥、用请求里的值重算摘要、认摘要算法的常量。
 *
 * 2026-12-05 用户：「请求这里有点卡，读取返回内容的时候是点不了另一个请求的，而且滚动也卡」。
 * 实测（840 KB 的业务脚本）：解析 0.13 秒、找解密调用 0.5 秒、收字面量 0.28 秒、试密钥一整段 1.6 秒，原来都在面板的主线程上。
 * 现在面板在 Worker 里调 runLocalJob（decoder-analysis.worker.ts 的 op: 'local-analysis'）；开不了 Worker 时在主线程上调同一个函数。
 * 进出都是普通数据（能在线程之间传），不带函数、不带语法树。
 */
import _traverse from '@babel/traverse';
import { parseCode } from './parser.js';
import { digestCalls, type DigestCall } from './digest-inputs.js';
import { digestStdOf, type DigestStd } from './digest-pipeline.js';
import { stringShapes, type StringShape } from './string-shapes.js';
import { decryptSites, withText, nearRanges, secretLiterals, numberLiterals, declaredSources, fnRangeAt, callOffsets, moduleRanges, type DecryptSite } from './decrypt-sites.js';
import { callerChain, moduleAt, type ChainImport, type ChainResult } from './call-chain.js';
import { hashCallSites } from './hash-place.js';
import { modPowEntries, matchModPow, decryptByModPow, modulusSpot, type BigCall, type RsaVerdict, type RsaCallDecrypt } from './rsa-check.js';
import { digestRecipe, type DigestRecipe } from './sign-export.js';
import { searchCipher, decodeOnly, type SecretSource, type CipherHit, type CipherSearchStats } from './cipher-search.js';
import { hexBytes } from './algo-kit.js';
import { aesBoxes, detectCryptoConstants, hashCandidates, type CryptoFinding } from './crypto-detect.js';
import { recomputeDigest, variantsFromFindings, formulaText, formulaValues, formulaInput, type Atom, type DigestKind } from './field-verdict.js';
import { decryptCandidates, outsideRefsFor, outsideRefFor, type DecryptCandidate, type OutsideRef } from './response-decode.js';
import { planFunctionExport, pageFunctionAt, nestedFnRanges, type ExportPlan, type ExportReject, type ExportValues, type PageFunctionRef } from './function-export.js';
import { shapeCandidates, type ShapeCandidate } from './shape-candidates.js';
import { cryptoEntries, matchCalls, explainText, jsonForms, paramsAt, traceFns, computedHeaderWrites, valueAssigns, valueFlow, ownNames, type ValueFlow, type TraceFn, type CryptoEntry, type RecordedCall, type CallSearch, type TextPart } from './crypto-calls.js';
import { passAt, paramSame, localMade, type PassKind } from './call-pass.js';
import { findFieldWriters, relateAcrossScripts, type FieldWriter, type RelatedWriter, type StackOffset, type WantedTarget } from './field-writers.js';
import { argFields, type ArgAsk } from './arg-fields.js';
import { uuidSources, uuidGensNamed, type UuidSource, type UuidGen } from './uuid-detect.js';
import { parseSm2Cipher, verifySm2, sm2KeySpots, sm2KeyUses, sm2SignMatch, type Sm2KeySpot, type Sm2KeyUse, type Sm2Verified, type Sm2SignMatch } from './sm2.js';
import { rsaDecryptWithKeys, rsaKeySpots, usedRsaKey, type RsaKeyDecrypt, type RsaKeySpot, type UsedRsaKey } from './rsa-key.js';
import { rsaModuli } from './body-facts.js';
import { detectInterpreters, vmReturnChain, type VmInterpreter, type VmChainStep } from './jsvmp.js';
import { viewGain, sourceMayName, stringTableHas, type ViewGain } from './view-gain.js';
import { xorEnvelope, scriptLiterals, type EnvelopeSample, type SeenPair, type XorEnvelope } from './xor-envelope.js';
import { charTableOf, type CharTable } from './char-table.js';
import { envelopeWriter, type EnvelopeWriter } from './envelope-writer.js';
import { searchPipeline, type SearchInput, type SearchResult } from './pipeline-search.js';
import { matchCipherCall, fixedSources, type CipherCall, type PageResult } from './cipher-call.js';
import { writtenExprs, replacesBtoa, type WrittenExpr, type WriteSpot } from './btoa-source.js';
import { keyUses, type KeyUses } from './key-uses.js';
import { fnTexts } from './live-text.js';

/** 一个函数在原文里的范围和它的参数个数、名字（按定义位置在页面里找函数对象用） */
export interface FnAt { start: number; end: number; arity: number; names: string[] }
/**
 * 没有暂停时导出、核对原文 [at[0], at[1]) 这个函数要在原文上看的几样（manual-panel.ts 的 exportProbe 原来在面板主线程上解析整个脚本）：
 * fn 原文里的这个函数（pageFunctionAt）；outside 从函数外面取到它的写法；fa 按定义位置找它要的（fnRangeAt）；nested 它里面嵌套的函数
 */
export interface ExportStatic { at: [number, number]; fn: PageFunctionRef | null; outside: string | null; fa: FnAt | null; nested: [number, number][] }

export type LocalJob =
  /** 脚本里加密 / 解密的调用，和它们附近的字面量 */
  | { job: 'sites'; code: string; kind: 'decrypt' | 'encrypt' }
  /** 这些范围各自对应的函数（范围是从还原后代码对回原文的，不一定正好落在函数的边上） */
  | { job: 'fn-ranges'; code: string; ranges: { start: number; end: number }[] }
  /** 从一个位置按调用关系往外找（offset），或从引入这些导出的地方接着找（imports：别的脚本，用完不留语法树） */
  | { job: 'call-chain'; code: string; offset?: number; imports?: ChainImport[] }
  /** 2026-12-18（match/1）：从含摘要常量的函数往外，页面调用摘要库的那一处（hash-place.ts） */
  | { job: 'hash-calls'; code: string; offset: number }
  /** 记录到的模幂调用里，哪一次的返回值就是这个值（本地用大整数重算核对），底数按填充拆开 */
  | { job: 'rsa-match'; value: string; calls: BigCall[]; maxMs?: number; texts?: string[] }
  /** 这个值是 RSA 密文：用记录到的模幂调用（私钥运算，可以是 CRT 的两次）在本地重算解开 */
  | { job: 'rsa-decrypt-calls'; value: string; calls: BigCall[]; maxMs?: number; /** 记录到的、可能就是那把密钥的文字 */ texts?: string[] }
  /** 算出密钥的那次调用（at）之后，代码里把密钥交给了哪几处调用（holds：那一层里拿着密文的变量） */
  | { job: 'key-uses'; code: string; at: number; holds: string[] }
  /** 模写在代码的哪个字面量里 */
  | { job: 'rsa-key-spot'; code: string; n: string }
  /** 这些位置各自在哪个打包模块里 */
  | { job: 'module-at'; code: string; offsets: number[] }
  /** 用这些来源当密钥在本地解 value */
  | { job: 'cipher'; value: string; sources: SecretSource[]; maxMs: number; /** 标准的解不开时再按这些改过的 S 盒试 AES */ sboxes?: string[] }
  /** 脚本里摘要算法的常量（标准的、改过的），和名字像标准摘要的函数 */
  | { job: 'crypto'; code: string }
  /** 这些位置和名字像摘要、签名的调用所在的模块里的字面量（可能是盐、密钥） */
  | { job: 'salts'; code: string; offsets: number[]; hashCall: string }
  /** 2026-12-25（zfcg 的 sign）：同一个「附近」里把字面量和别的值拼在一起的地方（core/string-shapes.ts） */
  | { job: 'shapes'; code: string; offsets: number[]; hashCall: string }
  /** 2026-12-14（match/1）：写入位置附近的整数字面量和只由数字算成的式子（第 5 步的搜索认「减去 / 加上的数」用） */
  | { job: 'num-literals'; code: string; offsets: number[]; hashCall: string }
  /** 2026-12-10 写这个字段的函数里调用的摘要函数：实参的各段、各段作为哪个字段发出去（core/digest-inputs.ts） */
  | { job: 'digest-inputs'; code: string; offsets: number[]; hashCall: string }
  /** 用这些值重算摘要；findings 是各脚本里认出的常量，改过的会换进标准实现一并试 */
  | { job: 'digest'; value: string; atoms: Atom[]; findings: CryptoFinding[][]; maxMs: number; shapes?: string[][] }
  /** 名字像解密、或里面调用了解密函数的函数（在页面里只读调用的候选） */
  | { job: 'decrypt-cands'; code: string }
  /** 这些函数从外面怎么取到（声明的名字、赋值左边的写法、对象.键），和各自里面嵌套的函数 */
  | { job: 'outside-refs'; code: string; items: { start: number; end: number }[] }
  /** 只是编码、没有加密的：解码（可以再有一层压缩）之后的文本 */
  | { job: 'decode-only'; value: string }
  /** 切出 at 所在的函数与它的依赖（沙箱里解密用） */
  | { job: 'export-plan'; code: string; at: number; as?: string }
  /** 2026-12-26 「复现代码」：这几个位置所在的函数要用外面的哪些名字（live-text.ts） */
  | { job: 'live-fns'; code: string; items: { at: number; cls: boolean }[] }
  /** 脚本里可以记录的加密函数（摘要、HMAC、加密、签名的入口） */
  | { job: 'crypto-entries'; code: string }
  /** 2026-12-14 《加密位置从值出发》：按代码写法挑出的做计算的函数（shape-candidates.ts） */
  | { job: 'shape-candidates'; code: string }
  /** 开始记录要的全部（2026-12-17）：认出的加密函数、名字像的那些各自调用的函数、按写法挑出的函数，只解析一遍 */
  | { job: 'record-scan'; code: string; entries: boolean; shapes: boolean }
  /** 记录到的加密调用里，哪一次算出了 value（返回值就是它，或拿参数在本地重算出了它）；findings：改过常量的摘要一并试 */
  | { job: 'match-calls'; value: string; calls: RecordedCall[]; findings: CryptoFinding[][]; maxMs: number; slice: boolean | 'after' }
  /** 这些位置各自对应的函数和它调用的函数（从写字段的函数往里追） */
  | { job: 'trace-fns'; code: string; at: { offset: number; end?: number; mode: 'write' | 'body' | 'loc' }[] }
  /** 名字是运行时算出来的请求头写入 */
  | { job: 'computed-writes'; code: string }
  /** 2026-12-06 同花顺：写进请求的那个变量在哪几处得到值（crypto-calls.ts 的 valueAssigns） */
  | { job: 'value-assigns'; code: string; offset: number }
  /** 2026-12-06 同花顺：V8 给的函数位置上的函数返回的是什么、把要返回的变量交给了谁（crypto-calls.ts 的 valueFlow） */
  | { job: 'value-flow'; code: string; offset: number }
  /** 2026-12-06 同花顺：这个函数自己声明的名字（在闭包里求值时不求它们；crypto-calls.ts 的 ownNames） */
  | { job: 'own-names'; code: string; offset: number; mode: 'loc' | 'in' }
  /** 这些位置各自所在的函数的参数名 */
  | { job: 'fn-params'; code: string; offsets: number[] }
  /** 2026-12-18 观鸟记录：一帧调用里面那个函数的那一行，交过去的第 index 个实参是什么（call-pass.ts） */
  | { job: 'call-pass'; code: string; items: { at: number; index: number }[] }
  /** 2026-12-18 8e：一帧所在的函数里，这个参数到这次调用为止改过没有（call-pass.ts 的 paramSame） */
  | { job: 'param-same'; code: string; items: { at: number; name: string }[] }
  /** 2026-12-18 8e：一帧所在的函数里，这个局部变量的值是不是在这个函数里拼出来的（call-pass.ts 的 localMade） */
  | { job: 'local-made'; code: string; items: { at: number; name: string }[] }
  /** 2026-12-16 「复现代码」：断点时的这次调用是不是标准的加密、解密（cipher-call.ts）。pieces、values：切出的代码、页面里读到的值，写死在里面的也当密钥、IV 试 */
  | { job: 'cipher-call'; args: unknown[]; got: PageResult | null; pieces?: string[]; values?: ExportValues; maxMs: number }
  /** 2026-12-06 spa14：at 处的调用的这几个实参各写进了请求的哪个字段（值和几个字段都相同时分是哪个；arg-fields.ts） */
  | { job: 'arg-fields'; code: string; at: number; args: ArgAsk[]; argc: number }
  /** 一段文字是由哪些值拼出来的 */
  /** json：别处见到的 JSON 文字（请求体、记录到的调用的参数）：消息里的 JSON 是由它改写出来的，整段标出来（crypto-calls.ts 的 jsonForms） */
  | { job: 'explain-text'; text: string; atoms: { label: string; text: string }[]; json?: { label: string; text: string }[] }
  /** 脚本里写这个字段的位置 */
  | { job: 'field-writers'; code: string; field: string; header: boolean; cookie: boolean }
  /**
   * 2026-12-06 chng（点一次字段等了 61 秒，大半在等用不上的还原视图）：这个脚本还没有还原视图、也没有运行时证据时，
   * 在原文上看还原视图对找这个字段有没有帮助（view-gain.ts）；没有帮助的连原文里的写入位置一起给出，面板就不等还原视图了
   */
  | { job: 'field-scan'; code: string; field: string; header: boolean; cookie: boolean }
  /** 2026-12-06 nhsa 的返回内容：这个脚本的还原视图能不能让这几个名字（decrypt、decode……）多出来（view-gain.ts，不分大小写）；null：不能 */
  | { job: 'view-gain'; code: string; names: string[] }
  | { job: 'export-static'; code: string; start: number; end: number }
  /** 几个脚本放在一起，按这次请求的调用栈给写入位置分类（写字段的函数和调用它的函数常常不在同一个文件里） */
  | { job: 'relate-writers'; scripts: { label: string; url: string; code: string; stack: StackOffset[] }[]; field: string; header: boolean; cookie: boolean }
  /** 2026-12-05 birdreport 的 requestid：写入位置写进去的值是不是生成 UUID 的函数给的（offsets：field-writers 给的 start） */
  | { job: 'uuid-sources'; code: string; offsets: number[] }
  /** 别的脚本里叫这些名字的、生成 UUID 的函数（写入位置调用的函数在别的脚本里时） */
  | { job: 'uuid-named'; code: string; names: string[] }
  /** 2026-12-05 知网登录的 pwd（SM2）：代码里的 SM2 公钥（曲线上的点） */
  | { job: 'sm2-keys'; code: string }
  /** 这几处公钥各自传给了哪些调用 */
  | { job: 'sm2-key-uses'; code: string; starts: number[] }
  /** 拿记录到的字节核对 SM2 的密文（C3、C2 的先后，明文） */
  | { job: 'sm2-match'; value: string; inputs: string[] }
  /** 2026-12-06 nhsa 的 signData：这个值是不是记录到的某次调用里的密钥对某个参数做的 SM2 签名（验签） */
  | { job: 'sm2-sign-match'; value: string; calls: { id: number; args: { s?: string; h?: string }[] }[]; maxMs?: number }
  /** 2026-12-05 剑鱼标讯的 secretKey（RSA 私钥解开的 AES 密钥）：拿写成文字的 RSA 密钥解密文 */
  | { job: 'rsa-key-decrypt'; keys: string[]; ciphers: string[]; maxMs?: number }
  /** 代码里写着的 RSA 密钥（私钥、公钥） */
  | { job: 'rsa-key-spots'; code: string }
  /** 2026-12-08 birdreport：代码里写着的 RSA 密钥的模（面板拿请求体比：像不像用它加密的；body-facts.ts 的 rsaModuli） */
  | { job: 'rsa-moduli'; code: string }
  /** 2026-12-06 chng（瑞数）：调用栈上的一帧在不在 JSVMP 解释器里（任意脚本，含 eval 生成的；只看代码形状） */
  | { job: 'vm-interpreters'; code: string }
  /** 从 fnStart 处的函数沿 return 的调用往下追，追到字节码解释器所在的函数（jsvmp.ts vmReturnChain） */
  | { job: 'vm-return-chain'; code: string; fnStart: number }
  /** 自定义编码的信封（分段明文 → 循环密钥异或 → Base64）：这一页带这个字段的各次请求一起认，认出来再在脚本里找写入位置。stack：这次请求的调用栈经过这个脚本；seen：记录加密调用时，返回这几个值的那几次调用录到的串 */
  | { job: 'xor-lead'; samples: EnvelopeSample[]; field: string; scripts: { code: string; stack: boolean }[]; seen?: SeenPair[] }
  /** 2026-12-14 未知自定义算法第 5 步：标准的摘要、密文、XOR 信封都解释不了的字段，用这一页带它的几次请求搜一条能执行的管线（pipeline-search.ts；有时间上限，纯计算） */
  | { job: 'pipeline-search'; input: Omit<SearchInput, 'now'> }
  /** 这几处写入写进去的值在代码里是怎么算的（btoa-source.ts）：看 Base64 那一步是不是浏览器自带的 btoa 做的 */
  | { job: 'written-exprs'; code: string; spots: WriteSpot[]; field: string; cookie: boolean }
  /** 这个脚本会不会把页面全局的 btoa 换成自己的 */
  | { job: 'replaces-btoa'; code: string };
/** xor-lead 的结果：writer.script 是传进来的 scripts 里的下标 */
export interface XorLead { env: XorEnvelope; writer: { script: number; w: EnvelopeWriter } | null }

/** 认出的一个解释器（vm-interpreters）：函数的起止、分发的写法、处理分支有几个、字节码多长（字面量时） */
export interface VmInterpreterSpot { fnName: string | null; fn: { start: number; end: number } | null; loop: { start: number; end: number }; dispatch: 'switch' | 'table' | 'if-tree'; confidence: 'high' | 'medium'; handlers: number; programLength: number | null }
/** vm-return-chain：起点函数到解释器所在函数的每一步，和那个解释器（依据原样给，字段结论里不写算法） */
export interface VmReturnChainSpot { steps: VmChainStep[]; spot: VmInterpreterSpot & { evidence: string[] } }

/** record-scan 的结果。inner：entries 里 kind 是 named 的，依次各自调用的函数；没要的、脚本解析不了的是空的 */
export interface RecordScan { entries: CryptoEntry[]; inner: (TraceFn | null)[]; shapes: ShapeCandidate[] }
/** sboxes：找加密调用时，脚本里可能是改过的 AES S 盒的表（crypto-detect.ts 的 aesBoxes） */
export interface SitesResult { sites: DecryptSite[]; literals: SecretSource[]; sboxes?: string[] }
export interface CipherResult { hit: CipherHit | null; stats: CipherSearchStats }
export interface CryptoResult {
  findings: CryptoFinding[];
  /** 名字像标准摘要的函数（只收有函数体的）：用固定输入核对用 */
  cands: { label: string; algo: string; at: number; fn: FnAt }[];
}
export interface DigestResult {
  match: null | {
    /** MD5、SHA-256、改过的 MD5…… */
    kindName: string;
    /** 改过的：改了哪几处 */
    changes?: string[];
    hmac: boolean;
    /** 这个值是怎么拼出来的（formulaText） */
    text: string;
    /** 各段的值（formulaValues） */
    values: string[];
    /** 实际送进摘要的消息（套了两层时是里面一层的输入）、HMAC 的密钥（formulaInput，参数框用） */
    message?: string;
    key?: string;
    /** 套了两层：message 是里面一层的输入 */
    inner?: boolean;
    /** 参与的值（拼进去的各段、套在外面的盐、HMAC 的密钥） */
    atoms: Atom[];
    /** 2026-12-10 写成管线用：拼法的各段（照顺序，sep 是夹在中间的分隔符）；std：能写成管线的摘要那一步时的算法、输出写法、HMAC 的密钥（digestStdOf） */
    parts?: (Atom | { sep: string })[];
    std?: DigestStd;
    /** 2026-12-24：导出签名函数用（sign-export.ts）：HMAC、套两层、截取、改过的常量都在里面；常量表认不出是哪种的没有 */
    recipe?: DigestRecipe;
  };
  kinds: string[];
  tried: number;
  ms: number;
  timedOut: boolean;
}
/** globals：调用栈上的函数在发请求之前调用、给出的脚本里没有定义的全局函数名（面板去找定义它们的脚本） */
export interface RelatedResult { related: RelatedWriter[][]; wanted: WantedTarget[]; globals?: string[] }
/** rsa-decrypt-calls 的结果：解开了的，连同页面用的那把密钥 */
export type RsaOpened = Omit<RsaCallDecrypt, 'used'> & { key: UsedRsaKey | null };
const rsaOpened = (r: RsaCallDecrypt | null, texts: string[]): RsaOpened | null => {
  if (!r) return null;
  const { used, ...rest } = r;
  return { ...rest, key: usedRsaKey(used, texts) };
};
/** field-scan 的结果。gain：还原视图比原文多得出什么（要等还原视图）；null 时 writers 是原文里的写入位置 */
export interface FieldScan { gain: ViewGain; writers: FieldWriter[] | null }
export type LocalResult = StringShape[] | RecordScan | KeyUses | CipherCall | DigestCall[] | XorLead | FieldScan | ViewGain | ExportStatic | Sm2SignMatch | VmInterpreterSpot[] | VmReturnChainSpot | RsaKeyDecrypt | RsaOpened | RsaKeySpot[] | Sm2KeySpot[] | Sm2KeyUse[][] | Sm2Verified | UuidSource[] | UuidGen[] | SitesResult | ChainResult | RsaVerdict | { start: number; end: number; how: 'der' | 'hex' } | ({ start: number; end: number } | null)[] | (FnAt | null)[] | CipherResult | CryptoResult | SecretSource[] | DigestResult | DecryptCandidate[] | OutsideRef[] | { steps: string[]; text: string } | null | ExportPlan | ExportReject | FieldWriter[] | RelatedResult | CryptoEntry[] | CallSearch | TextPart[] | (string[] | null)[] | (TraceFn | null)[] | { start: number; end: number }[] | (string | null)[] | ValueFlow | SearchResult | (WrittenExpr | null)[] | PassKind[] | ('same' | 'changed' | 'unknown')[] | ('made' | 'copied' | 'unknown')[] | boolean;

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;

// 解析结果留最近用过的几个脚本（同一个页面上连着点几个请求、几个字段，用的是同一批脚本）。面板闲了两分钟会把这个 Worker 关掉，这些就都放掉了。
//
// 2026-12-05 qcc（一个页面 7 个 0.2～2 MB 的脚本）：点「记录加密调用」后刷新页面再点字段，面板整个不再回应。实测面板这个进程里各线程的 JS 堆：
// 记录用的 Worker 989 MB（7 个脚本的语法树都留着）、找写入位置的 Worker 585 MB、还原视图的三个 Worker 各 400～870 MB、面板页面 290 MB，
// 加起来过了 4 GB——Chrome 一个进程里所有线程的 JS 堆合用 4 GB，占满后哪个线程都分不到内存，面板停在那里。
// 用 Node 量过：语法树本身是源码的 50～110 倍；遍历过一遍后 Babel 给每个节点留着路径和作用域，再占两倍（8 个脚本 8.6 MB：557 MB → 1802 MB）；
// 清掉这份缓存回到 558 MB。解析很快（2 MB 约 0.3 秒），所以：
//  · 留着的语法树按源码大小算，加起来不超过 AST_KEEP_CHARS，最多 AST_KEEP 个（刚用的那个总是留着）；
//  · 留着的加起来超过 AST_PATHS_KEEP_CHARS 时，每个活做完把路径缓存清掉（小脚本不清：同一批脚本接着用，不用重新建）；
//  · 开始记录时把页面上每个脚本扫一遍的活（crypto-entries、computed-writes）用完不留。
const AST_KEEP = 10;
const AST_KEEP_CHARS = 3_000_000;
const AST_PATHS_KEEP_CHARS = 1_500_000;
const asts = new Map<string, { ast: ReturnType<typeof parseCode>; chars: number }>();
function astKey(code: string): string {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = (Math.imul(h, 31) + code.charCodeAt(i)) | 0;
  return code.length + ':' + h + ':' + code.slice(0, 48) + code.slice(-48);
}
function astsChars(): number {
  let total = 0;
  for (const v of asts.values()) total += v.chars;
  return total;
}
function astOf(code: string): ReturnType<typeof parseCode> {
  const key = astKey(code);
  const hit = asts.get(key);
  if (hit) { asts.delete(key); asts.set(key, hit); return hit.ast; }
  const ast = parseCode(code);
  asts.set(key, { ast, chars: code.length });
  let total = astsChars();
  while (asts.size > 1 && (asts.size > AST_KEEP || total > AST_KEEP_CHARS)) {
    const oldest = asts.keys().next().value as string;
    total -= asts.get(oldest)!.chars;
    asts.delete(oldest);
  }
  return ast;
}
/** 只用这一次的：留着的直接用，没有的解析了不留 */
function astOnce(code: string): ReturnType<typeof parseCode> {
  return asts.get(astKey(code))?.ast ?? parseCode(code);
}
function allEntries(ast: any): CryptoEntry[] {
  return [...cryptoEntries(ast), ...modPowEntries(ast).map((e) => ({ ...e, kind: 'helper' as const }))].sort((a, b) => a.start - b.start);
}
function recordScan(ast: any, wantEntries: boolean, wantShapes: boolean): RecordScan {
  const entries = wantEntries ? allEntries(ast) : [], named = entries.filter((e) => e.kind === 'named');
  return { entries, inner: named.length ? traceFns(ast, named.map((e) => ({ offset: e.bodyStart, mode: 'body' as const }))) : [], shapes: wantShapes ? shapeCandidates(ast) : [] };
}
/**
 * 2026-12-15：面板对每个脚本先做 'salts' 再做 'num-literals'，两个活的写入位置和摘要调用的写法一样，「附近」也一样。
 * 按语法树记下来（只有数字，不带路径；语法树不留了这份也跟着放掉），第二个活不再遍历、不再建一遍作用域
 */
type Near = { offs: number[]; ranges: { start: number; end: number }[] };
const nearBy = new WeakMap<object, Map<string, Near>>();
function nearOf(ast: object, offsets: number[], hashCall: string): Near {
  const key = offsets.join(',') + '|' + hashCall;
  let m = nearBy.get(ast);
  if (!m) { m = new Map(); nearBy.set(ast, m); }
  const hit = m.get(key);
  if (hit) return hit;
  const offs = [...offsets, ...callOffsets(ast as any, new RegExp(hashCall, 'i'), 60)];
  const v: Near = { offs, ranges: moduleRanges(ast as any, offs) };
  if (m.size >= 8) m.delete(m.keys().next().value as string);
  m.set(key, v);
  return v;
}
/** 一个活做完：留着的语法树多了就把遍历留下的路径、作用域清掉（按语法树留着的写入位置带着路径，一起不留） */
function afterJob(): void {
  if (astsChars() <= AST_PATHS_KEEP_CHARS) return;
  try { (traverse as any).cache.clear(); } catch { /* 这个版本没有 */ }
  writersOf = new WeakMap();
}

/**
 * 写入位置按语法树留着。relateAcrossScripts 靠写入位置这个对象本身找回它在语法树里的节点（field-writers.ts 的 writerPaths），
 * 所以分类时用的必须是这里找出来的那一批对象，不能是在线程之间传过一遍的副本（副本找不回节点，「用到了这个对象」这一类就认不出来）
 */
let writersOf = new WeakMap<object, Map<string, FieldWriter[]>>();
function writersIn(code: string, field: string, header: boolean, cookie: boolean): FieldWriter[] {
  const ast = astOf(code) as unknown as object;
  let m = writersOf.get(ast);
  if (!m) { m = new Map(); writersOf.set(ast, m); }
  const k = (header ? 'h' : '') + (cookie ? 'c' : '') + ':' + field;
  let ws = m.get(k);
  if (!ws) {
    // 名字在源码里（转义还原之后）根本没有出现：一处写入也不会有，不用走语法树（2.4 MB 的脚本走一遍要几秒）
    ws = sourceMayName(code, field) ? findFieldWriters(ast as any, code, field, header, cookie) : [];
    if (m.size >= 16) m.delete(m.keys().next().value as string);
    m.set(k, ws);
  }
  return ws;
}

/** 改过常量的变体：几个脚本里一样的只留一个 */
function variantsOf(findings: CryptoFinding[][]): DigestKind[] {
  const out: DigestKind[] = [];
  for (const fs of findings) for (const k of variantsFromFindings(fs)) if (!out.some((x) => x.name === k.name && (x.changes ?? []).join() === (k.changes ?? []).join())) out.push(k);
  return out;
}

/** 认出的解释器 → 交回面板的摘要（不带语法树节点） */
function vmSpot(v: VmInterpreter): VmInterpreterSpot {
  return {
    fnName: v.fnName, fn: v.fn && typeof v.fn.start === 'number' && typeof v.fn.end === 'number' ? { start: v.fn.start, end: v.fn.end } : null,
    loop: { start: v.loop.start ?? 0, end: v.loop.end ?? 0 }, dispatch: v.dispatch, confidence: v.confidence, handlers: v.handlers.length, programLength: v.programLength ?? null,
  };
}

export function runLocalJob(j: LocalJob): LocalResult {
  try { return runJob(j); } finally { afterJob(); }
}
function runJob(j: LocalJob): LocalResult {
  switch (j.job) {
    case 'sites': {
      const ast = astOf(j.code);
      const sites = withText(decryptSites(ast as any, j.kind), j.code);
      let literals: SecretSource[] = [];
      if (sites.length) { try { literals = secretLiterals(ast as any, nearRanges(ast as any, sites.slice(0, 8)), ''); } catch { literals = []; } }
      // 2026-12-22 观鸟记录：解码函数（decode）里的解密调用属性名被混淆成计算成员，decryptSites 认不出来、
      // 找不到调用点，但函数本身被 decryptCandidates 认出来了。它的密钥、IV 字面量仍可能藏在脚本里（字符串表里），
      // 把整份脚本的字面量也交给本地标准算法试一次。只在解密方向、且确实认出了名字像解密的函数时做
      else if (j.kind === 'decrypt') {
        try { if (decryptCandidates(ast as any).length) literals = secretLiterals(ast as any, [], ''); } catch { literals = []; }
      }
      // 调用里写明的 iv（带着 mode、padding）：cipher-search 先用它解 CBC 的第一个分组
      literals.push(...declaredSources(sites));
      const sboxes = j.kind === 'encrypt' ? aesBoxes(ast as any) : [];
      return { sites, literals, ...(sboxes.length ? { sboxes } : {}) };
    }
    case 'rsa-match':
      return matchModPow(j.value, j.calls, j.maxMs, j.texts);
    case 'rsa-decrypt-calls':
      return rsaOpened(decryptByModPow(j.value, j.calls, j.maxMs), j.texts ?? []);
    case 'rsa-key-spot':
      return modulusSpot(j.code, j.n);
    case 'key-uses':
      return keyUses(astOf(j.code) as any, j.at, j.holds);
    case 'module-at':
      return moduleAt(astOf(j.code) as any, j.offsets);
    case 'call-chain':
      return j.offset !== undefined ? callerChain(astOf(j.code) as any, j.code, { offset: j.offset }) : callerChain(astOnce(j.code) as any, j.code, { imports: j.imports ?? [] });
    case 'hash-calls':
      return hashCallSites(astOf(j.code) as any, j.code, j.offset);
    case 'fn-ranges': {
      const ast = astOf(j.code);
      return j.ranges.map((r) => fnRangeAt(ast as any, r.start, r.end));
    }
    case 'cipher': {
      const std = searchCipher(j.value, j.sources, { maxMs: j.maxMs });
      if (std.hit) return std;
      // 几张表合起来最多多用一秒：解不开时不让人多等
      const boxes = j.sboxes ?? [], until = Date.now() + Math.min(j.maxMs, 1000);
      for (const [i, h] of boxes.entries()) {
        const r = searchCipher(j.value, j.sources, { maxMs: Math.max(50, (until - Date.now()) / (boxes.length - i)), sbox: hexBytes(h)! });
        std.stats.tried += r.stats.tried;
        std.stats.timedOut ||= r.stats.timedOut;
        if (r.hit) return { hit: r.hit, stats: { ...r.stats, tried: std.stats.tried } };
      }
      return std;
    }
    case 'crypto': {
      const ast = astOf(j.code);
      const cands: CryptoResult['cands'] = [];
      for (const c of hashCandidates(ast as any)) {
        if (!c.fn || cands.length >= 24) continue;
        const r = fnRangeAt(ast as any, c.fn.start, c.fn.end);
        if (r) cands.push({ label: c.label, algo: c.algo, at: c.at, fn: r });
      }
      return { findings: detectCryptoConstants(ast as any), cands };
    }
    case 'digest-inputs':
      return digestCalls(astOf(j.code) as any, j.code, j.offsets, new RegExp(j.hashCall, 'i'));
    case 'salts': {
      const ast = astOf(j.code);
      return secretLiterals(ast as any, nearOf(ast, j.offsets, j.hashCall).ranges, '').filter((s) => s.near && typeof s.text === 'string' && s.text.length <= 128);
    }
    case 'shapes': {
      const ast = astOf(j.code);
      return stringShapes(ast as any, nearOf(ast, j.offsets, j.hashCall).ranges);
    }
    case 'num-literals': {
      const ast = astOf(j.code);
      const near = nearOf(ast, j.offsets, j.hashCall);
      return numberLiterals(ast as any, near.ranges, near.offs);
    }
    case 'digest': {
      const r = recomputeDigest(j.value, j.atoms, variantsOf(j.findings), { maxMs: j.maxMs, ...(j.shapes ? { shapes: j.shapes } : {}) });
      const m = r.match;
      return {
        match: m ? {
          kindName: m.kind.name, ...(m.kind.changes ? { changes: m.kind.changes } : {}), hmac: !!m.hmacKey, text: formulaText(m), values: formulaValues(m), ...formulaInput(m),
          atoms: [...m.parts.filter((p): p is Atom => !('sep' in p)), ...(m.inner?.tail ? [m.inner.tail] : []), ...(m.hmacKey ? [m.hmacKey] : [])],
          parts: m.parts,
          ...(() => { const recipe = digestRecipe(m, j.value); return recipe ? { recipe } : {}; })(),
          ...(() => { const std = digestStdOf(m); return std ? { std } : {}; })(),
        } : null,
        kinds: r.kinds, tried: r.tried, ms: r.ms, timedOut: r.timedOut,
      };
    }
    case 'decrypt-cands':
      return decryptCandidates(astOf(j.code) as any);
    case 'outside-refs':
      return outsideRefsFor(astOf(j.code) as any, j.code, j.items);
    case 'decode-only':
      return decodeOnly(j.value);
    case 'live-fns': return fnTexts(astOf(j.code) as any, j.code, j.items);
    case 'export-plan':
      return planFunctionExport(j.code, j.at, j.as);
    case 'crypto-entries':
      return allEntries(astOnce(j.code) as any);
    case 'shape-candidates':
      return shapeCandidates(astOnce(j.code) as any);
    case 'record-scan':
      return recordScan(astOnce(j.code) as any, j.entries, j.shapes);
    case 'match-calls':
      return matchCalls(j.value, j.calls, { extra: variantsOf(j.findings), maxMs: j.maxMs, slice: j.slice });
    case 'trace-fns':
      return traceFns(astOf(j.code) as any, j.at);
    case 'computed-writes':
      return computedHeaderWrites(astOnce(j.code) as any);
    case 'value-assigns':
      return valueAssigns(astOf(j.code) as any, j.code, j.offset);
    case 'value-flow':
      return valueFlow(astOf(j.code) as any, j.code, j.offset);
    case 'own-names':
      return ownNames(astOf(j.code) as any, j.offset, j.mode);
    case 'cipher-call':
      return matchCipherCall({ args: j.args, got: j.got, maxMs: j.maxMs, ...(j.pieces ? { fixed: fixedSources(j.pieces, j.values ?? {}), hint: j.pieces.join('\n') } : {}) });
    case 'fn-params':
      return paramsAt(astOf(j.code) as any, j.offsets);
    case 'call-pass':
      return passAt(astOf(j.code) as any, j.items);
    case 'param-same':
      return paramSame(astOf(j.code) as any, j.items);
    case 'local-made':
      return localMade(astOf(j.code) as any, j.items);
    case 'arg-fields':
      return argFields(astOf(j.code) as any, j.code, j.at, j.args, j.argc);
    case 'explain-text':
      return explainText(j.text, j.json?.length ? [...jsonForms(j.text, j.json), ...j.atoms] : j.atoms);
    case 'field-writers':
      return writersIn(j.code, j.field, j.header, j.cookie);
    case 'export-static': {
      const ast = astOf(j.code) as any;
      const fn = pageFunctionAt(ast, j.code, j.start, j.end);
      if (!fn) return { at: [j.start, j.end], fn: null, outside: null, fa: null, nested: [] };
      return { at: [j.start, j.end], fn, outside: outsideRefFor(ast, j.code, fn.start, fn.end), fa: fnRangeAt(ast, fn.start, fn.end), nested: nestedFnRanges(ast, fn.start, fn.end) };
    }
    case 'view-gain': {
      const ast = astOf(j.code) as any;
      for (const n of j.names) { const g = viewGain(ast, n, true); if (g) return g; }
      return stringTableHas(ast, j.names) ? 'strings' : null;
    }
    case 'field-scan': {
      const gain = viewGain(astOf(j.code) as any, j.field, j.header, j.cookie);
      return { gain, writers: gain ? null : writersIn(j.code, j.field, j.header, j.cookie) };
    }
    case 'relate-writers':
      return relateAcrossScripts(j.scripts.map((x) => ({ label: x.label, url: x.url, ast: astOf(x.code) as any, stack: x.stack, writers: writersIn(x.code, j.field, j.header, j.cookie) })));
    case 'uuid-sources':
      return uuidSources(astOf(j.code) as any, j.code, j.offsets);
    case 'written-exprs':
      return writtenExprs(astOf(j.code) as any, j.code, j.spots, j.field, j.cookie);
    case 'replaces-btoa':
      return replacesBtoa(astOnce(j.code) as any);
    case 'uuid-named':
      return uuidGensNamed(astOnce(j.code) as any, j.code, j.names);
    case 'sm2-keys':
      return sm2KeySpots(j.code);
    case 'sm2-key-uses':
      return sm2KeyUses(astOf(j.code) as any, j.code, j.starts);
    case 'sm2-match': {
      const c = parseSm2Cipher(j.value);
      return c ? verifySm2(c, j.inputs) : null;
    }
    case 'sm2-sign-match':
      return sm2SignMatch(j.value, j.calls, j.maxMs);
    case 'rsa-key-decrypt':
      return rsaDecryptWithKeys(j.keys, j.ciphers, j.maxMs);
    case 'rsa-key-spots':
      return rsaKeySpots(j.code);
    case 'rsa-moduli':
      return rsaModuli(j.code);
    case 'vm-interpreters':
      // 2026-12-07：原来截到前 12 个。一份 SDK 脚本里认出 29 个，签名用的那几个排在第 13 个以后，帧对不上（vmOfFrame）。每个只有一百多字节
      return detectInterpreters(astOnce(j.code) as any).slice(0, 200).map(vmSpot);
    case 'vm-return-chain': {
      const c = vmReturnChain(astOnce(j.code) as any, j.fnStart);
      return c ? { steps: c.steps, spot: { ...vmSpot(c.vm), evidence: c.vm.evidence } } : null;
    }
    case 'xor-lead': return xorLead(j);
    case 'pipeline-search': return searchPipeline(j.input);
  }
}

// 每个脚本的字符串字面量、写死的数、拼字的字符表（同一批脚本接着点别的字段时不再读；留最近的 40 个）
const scriptLits = new Map<string, { strings: string[]; numbers: number[]; ct: CharTable | null }>();
function scriptLitsOf(code: string): { strings: string[]; numbers: number[]; ct: CharTable | null } {
  const key = astKey(code);
  const hit = scriptLits.get(key);
  if (hit) { scriptLits.delete(key); scriptLits.set(key, hit); return hit; }
  const l = scriptLiterals(code);
  const ct = charTableOf(code, () => astOf(code));
  const v = { strings: ct ? [...l.strings, ...ct.aliases.values()] : l.strings, numbers: l.numbers, ct };
  scriptLits.set(key, v);
  while (scriptLits.size > 40) scriptLits.delete(scriptLits.keys().next().value as string);
  return v;
}
/**
 * 2026-12-07 七麦 analysis：认「分段明文 → 循环密钥异或 → Base64」这一类（core/xor-envelope.ts），认出来了再找写入位置：
 * 含时间那段减去的数的脚本、有拼字字符表的脚本、这次请求调用栈上的脚本，最多看 20 个（core/envelope-writer.ts）。
 * 只读值和源码；在 Worker 里做（读每个脚本的字面量、解析找写入位置都不轻，不放在面板的主线程上）
 */
function xorLead(j: { samples: EnvelopeSample[]; field: string; scripts: { code: string; stack: boolean }[]; seen?: SeenPair[] }): XorLead | null {
  const lits = j.scripts.map((s) => scriptLitsOf(s.code));
  // 有字符表的、调用栈上的脚本的字面量排在前面（字面量多时后面的会被截掉）
  const order = j.scripts.map((_, i) => i).sort((a, b) => Number(!!lits[b].ct || j.scripts[b].stack) - Number(!!lits[a].ct || j.scripts[a].stack));
  const env = xorEnvelope(j.samples, { literals: order.flatMap((i) => lits[i].strings), numbers: order.flatMap((i) => lits[i].numbers), seen: j.seen });
  if (!env) return null;
  const nums = env.segs.flatMap((s) => (s.role.kind === 'time-offset' && s.role.literal !== null ? [String(s.role.literal)] : []));
  const cand = order.filter((i) => nums.some((n) => j.scripts[i].code.includes(n)) || !!lits[i].ct || j.scripts[i].stack).slice(0, 20);
  for (const i of cand) {
    let w: EnvelopeWriter | null = null;
    try { w = envelopeWriter(j.scripts[i].code, env, j.field, lits[i].ct, astOf(j.scripts[i].code)); } catch { w = null; }
    if (w) return { env, writer: { script: i, w } };
  }
  return { env, writer: null };
}
