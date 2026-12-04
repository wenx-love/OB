// 只保存地址和原文。历史条目永远不传给解码器、调试器或站点缓存。
export interface PastFile {
  url: string;
  source: string | null;
  documentUrl: string;
}

export function sameSite(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  try {
    if (a.startsWith('file:') && b.startsWith('file:')) return new URL('.', a).href === new URL('.', b).href;
    const origin = new URL(a).origin;
    return origin !== 'null' && origin === new URL(b).origin;
  } catch { return false; }
}

export function scriptResource(url: string, type?: string): boolean {
  return /^(https?|file):/i.test(url) &&
    (type?.toLowerCase() === 'script' || /\.m?js$/i.test(url.split(/[?#]/, 1)[0]));
}

export function sourceText(body: unknown, encoding?: string): string | null {
  if (typeof body !== 'string' || !body) return null;
  if (!encoding) return body;
  if (encoding !== 'base64') return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(Uint8Array.from(atob(body), c => c.charCodeAt(0))) || null;
  } catch { return null; }
}

export class FileHistory {
  private pages: Map<string, PastFile>[] = [];
  private pending = new Map<string, PastFile>();

  // 在异步取正文之前登记。即使紧接着发生导航，也能解释网络面板里这条请求去了哪里。
  note(url: string): PastFile {
    const file = this.pending.get(url) ?? { url, source: null, documentUrl: '' };
    this.pending.set(url, file);
    return file;
  }

  archive(from: string | undefined, to: string, files: readonly { url: string; source: string }[]): void {
    if (!sameSite(from, to)) { this.clear(); return; }
    for (const { url, source } of files) if (url) this.note(url).source = source;
    for (const file of this.pending.values()) file.documentUrl = from!;
    this.pages.unshift(this.pending);
    this.pending = new Map();
    this.pages.splice(3);
    this.trim();
  }

  late(file: PastFile, source: string): boolean {
    if (file.source !== null || !this.pages.some(p => p.get(file.url) === file)) return false;
    file.source = source;
    this.trim();
    return true;
  }

  private trim(): void {
    let rows = 300, chars = 8 * 1024 * 1024;
    for (const page of this.pages) for (const [url, file] of page) {
      if (--rows < 0) { page.delete(url); continue; }
      if ((file.source?.length ?? 0) > chars) file.source = null;
      chars -= file.source?.length ?? 0;
    }
  }

  files(): PastFile[] { return this.pages.flatMap(p => Array.from(p.values())); }
  clear(): void { this.pages = []; this.pending.clear(); }
}

export function mountHistory(list: HTMLElement, shortUrl: (url: string) => string) {
  const details = document.createElement('details');
  details.id = 'file-history';
  details.hidden = true;
  details.title = '保留同站点最近三次换页的文件。关闭面板或清理站点缓存后清除。';
  const summary = document.createElement('summary');
  const rows = document.createElement('div');
  details.append(summary, rows);
  list.before(details);

  const dialog = document.createElement('dialog');
  dialog.id = 'file-history-source';
  dialog.setAttribute('aria-label', '历史文件原文');
  const caption = document.createElement('p');
  const source = document.createElement('textarea');
  source.readOnly = true;
  source.wrap = 'off';
  source.setAttribute('aria-label', '只读原文');
  const close = document.createElement('button');
  close.textContent = '关闭';
  close.onclick = () => dialog.close();
  dialog.onclose = () => { source.value = ''; caption.textContent = ''; };
  dialog.append(caption, source, close);
  document.body.append(dialog);

  let matches: PastFile[] = [];
  function render() {
    rows.replaceChildren();
    if (!details.open) return;
    for (const file of matches) {
      const button = document.createElement('button');
      button.textContent = shortUrl(file.url) + (file.source === null ? '（无原文）' : '');
      button.title = file.url + '\n来自 ' + file.documentUrl;
      button.onclick = () => {
        caption.textContent = button.title + '\n历史文件，只读。不能用于当前页断点解码。';
        source.value = file.source ?? '未取得响应正文，或正文超过历史文件的内存上限。';
        dialog.showModal();
      };
      rows.append(button);
    }
  }
  details.ontoggle = render;
  return (files: PastFile[], words: string[]) => {
    if (dialog.open && files.length === 0) dialog.close();
    matches = files.filter(f => words.every(w => f.url.toLowerCase().includes(w)));
    summary.textContent = '历史文件（只读） · ' + matches.length;
    details.hidden = !matches.length;
    if (words.length && matches.length) details.open = true;
    render();
    return matches.length;
  };
}
