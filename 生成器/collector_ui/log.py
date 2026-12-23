"""操作日志的显示格式。仅整理界面文字，脚本输出仍可供自检和命令行读取。"""
import re
import tkinter as tk


_COUNTS = {'totalCount': ('总条数', '条'), '最大页数': ('最大页数', '页'),
           '本页条数': ('本页', '条'), '已抓取条数': ('已采集', '条')}


def _sentence(text):
    # 只用于已知的中文叙述句。路径、字段值、异常和脚本的其他输出保留原文。
    return text if text.endswith(('。', '！', '？', '…', '.', '!', '?')) else text + '。'


class LogText(tk.Text):
    def apply_theme(self, theme):
        c, p = theme.colors, theme.px
        self.configure(background=c['log'], foreground=c['text'], insertbackground=c['text'],
                       selectbackground=c['selection'], selectforeground=c['text'])
        bold = theme.font(15, 'bold')
        self.tag_configure('section', foreground=c['blue'], font=theme.font(16, 'bold'), spacing1=p(9))
        self.tag_configure('page', font=bold, spacing1=p(6))
        self.tag_configure('value', foreground=c['blue'], font=bold)
        self.tag_configure('success', foreground=c['success'], font=bold)
        self.tag_configure('warning', foreground=c['warning'], font=bold)
        self.tag_configure('error', foreground=c['danger'], font=bold)
        self.tag_configure('muted', foreground=c['muted'])
        self.tag_configure('detail', foreground=c['muted'])
        self.tag_configure('mono', font=('Cascadia Mono', -p(15)))
        self.tag_raise('sel')

    def append(self, text, *, tag=None, selftest=False):
        """界面消息独立成行；脚本可能分多次写出一行，未写完时也要实时可见。"""
        if tag is not None:
            if self.compare('end-1c', '!=', 'end-1c linestart'):
                self.append('\n', selftest=selftest)
            self.insert('end', text, tag)
            return
        if '\n' in text:
            # 直接从控件取未结束的一行，清空日志后不会重新带出旧片段。
            partial = self.get('end-1c linestart', 'end-1c')
            if partial:
                self.delete('end-1c linestart', 'end-1c')
            *lines, text = (partial + text).split('\n')
            for line in lines:
                line = line.removesuffix('\r')
                if line:
                    self._line(line, selftest)
        if text:
            self.insert('end', text, ())

    def _row(self, *parts, after='', compact_after='', group=''):
        """用换行符的标签标记可合并的相邻字段，跨分片也只需检查上一行。"""
        if after and after in self.tag_names('end-2c'):
            self.delete('end-2c')
            self.insert('end', '    ', ())
        elif compact_after and compact_after in self.tag_names('end-2c'):
            # 仅在两行都已收到时折叠换行，避免把警告或异常接到上一行末尾。
            self.tag_add('detail', 'end-2c')
        self.insert('end', *parts, '\n', group)

    def _confirm_start_page(self, page):
        # 只补本轮标题，后续翻页、清空日志都不会改写已显示的起始页。
        if 'run_start' not in self.mark_names():
            return
        title = self.get('run_start', 'run_start lineend')
        if title.startswith('开始运行采集    结束页：'):
            self.insert(f'run_start +{title.index("结束页：")}c', f'起始页：{page}    ', 'section')

    def _line(self, line, selftest):
        if line == '=== 汇总 ===':
            self.insert('end', ('自检汇总' if selftest else '采集汇总') + '\n', 'section')
            return
        if not selftest and (m := re.match(r'检测到未抓完的 result\.json：.*从第 (\d+) 页继续', line)):
            self._confirm_start_page(m[1])
        if m := re.fullmatch(r'=== 第 (\d+) 页，(.*) ===', line):
            if not selftest:
                self._confirm_start_page(m[1])
            self._row(f'第 {m[1]} 页', 'page', '    ' + m[2], 'detail', group='page_end')
            return
        if m := re.fullmatch(r'接口状态码：\s*(\d{3})', line):
            if not m[1].startswith('2'):
                self.insert('end', '接口状态码：' + m[1] + '\n', 'error')
            elif 'page_end' in self.tag_names('end-2c'):
                self._row('HTTP ' + m[1], 'detail', after='page_end', group='ok_end')
            else:
                self.insert('end', f'HTTP {m[1]}\n', 'detail')
            return
        key, _, data = line.partition('：')
        if key in _COUNTS and (m := re.fullmatch(r'\s*(\d+|未知|None)(（.*）)?', data)):
            label, unit = _COUNTS[key]
            value = f'{m[1]} {unit}' if m[1].isdigit() else '未知'
            self._row(label + '：', '', value, 'value', m[2] or '', 'muted',
                      after='counts_end' if key != 'totalCount' else '', compact_after='ok_end',
                      group='counts_end' if key in ('totalCount', '最大页数') else 'rows_end')
            return
        if m := re.fullmatch(r'已保存第 (\d+) 页进度：累计 (\d+) 条 -> (?:.*[\\/])?result\.json', line):
            # 完整路径只在汇总或停止时显示；自检写的是临时文件。
            label = f'自检第 {m[1]} 页' if selftest else f'已保存第 {m[1]} 页'
            tag = 'detail' if 'rows_end' in self.tag_names('end-2c') else 'muted'
            self._row(label, tag, f'    累计 {m[2]} 条', 'value', compact_after='rows_end', group='saved_end')
            return
        if m := re.fullmatch(r'本页耗时 ([\d.]+)s（累计 ([\d.]+)s，已抓 (\d+) 条(?:，预计剩余约 (\d+)s)?）', line):
            timing = f'本页耗时 {m[1]} 秒    已用 {m[2]} 秒'
            saved = 'saved_end' in self.tag_names('end-2c')
            if not saved:
                timing += f'    已采集 {m[3]} 条'
            eta = f'    预计剩余约 {m[4]} 秒' if m[4] else ''
            self._row(timing, 'detail' if saved else 'muted', eta, 'muted', after='saved_end')
            return
        if m := re.fullmatch(r'总耗时：([\d.]+)s(?:，平均每页 ([\d.]+)s)?', line):
            avg = f'    平均每页：{m[2]} 秒' if m[2] else ''
            self._row('总耗时：', '', m[1] + ' 秒', 'value', avg, 'muted')
            return
        if key == '保存到' and data:
            path = data.lstrip()
            if selftest:
                self.insert('end', f'自检临时文件：{path}\n', 'detail')
            else:
                self._row('保存到：', 'value', path, '')
            return

        if line.startswith('预判：'):
            if any(word in line for word in ('没认出', '没识别', '没有可用', '可能', '缺少', '失败')):
                self.insert('end', line + '\n', 'warning')
            elif any(word in line for word in ('翻页', '分页', '总条数')):
                self._row('预判：', 'value', data, '')
            else:
                self.insert('end', line + '\n', 'detail')
        elif line.startswith('扫描目录：'):
            self._row('扫描目录：', 'value', data, '')
        elif re.match(r'共 [\d,]+ 个文件，', line):
            self.insert('end', line + '\n', 'value')
        elif re.match(r'(?:\d{4}-\d\d-\d\d \d\d:\d\d|未知) +[\d,]+ 字节 ', line):
            self.insert('end', line + '\n', ('mono', 'detail'))
        elif line.startswith('下方仅预览'):
            self.insert('end', line + '\n', 'detail')
        elif line.startswith(('提醒：', '注意：', '提示：', '已跳过 ', '没有找到可统计', '达到安全上限')):
            self.insert('end', _sentence(line) + '\n', 'warning')
        elif line.startswith(('无法读取所选目录', '没有成功保存')):
            self.insert('end', _sentence(line) + '\n', 'error')
        elif line.startswith(('部分派生输出未更新', 'Traceback ')) or re.match(
                r'^[^：]{0,32}(?:失败|错误|出错)[：，（]|^\w+Error:', line):
            self.insert('end', line + '\n', 'error')
        elif line.endswith('停止翻页') or (line.startswith('本页 ') and line.endswith('均与之前重复')):
            self.insert('end', _sentence(line.replace('totalCount=', '总条数：')) + '\n', 'muted')
        else:
            self.insert('end', line + '\n', ())
