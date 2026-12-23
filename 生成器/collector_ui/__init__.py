"""生成采集器的桌面视图。操作回调和数据仍由 App 提供。"""
import ctypes
import sys
import tkinter as tk
from tkinter import ttk

from .log import LogText
from .theme import Theme


def create_root():
    if sys.platform == 'win32':
        ctypes.windll.user32.SetProcessDPIAware()
    root = tk.Tk()
    root.withdraw()
    root.title('生成采集器')
    return root


class Window:
    MAX_LOG_LINES = 3000
    TRIM_SLACK = 200

    def __init__(self, app):
        self.root = root = app.root
        self.theme = Theme(root)
        self.px = p = self.theme.px
        self.icons = {}
        root.iconphoto(True, self.theme.icons[False]['logo'])
        width = min(p(980), root.winfo_screenwidth() - p(48))
        height = min(p(750), root.winfo_screenheight() - p(104))
        x = (root.winfo_screenwidth() - width) // 2
        y = (root.winfo_screenheight() - height) // 2 - p(16)
        root.geometry(f'{width}x{height}+{x}+{y}')
        root.minsize(min(width, p(790)), min(height, p(550)))

        page = ttk.Frame(root, style='Page.TFrame')
        page.pack(fill='both', expand=True, padx=p(24), pady=p(12))

        self._settings(page, app)
        self._actions(page, app)
        self._console(page)
        root.deiconify()

    def _icon(self, widget, name, compound='left'):
        self.icons[widget] = name
        widget.configure(image=self.theme.icons[self.theme.dark][name], compound=compound)
        return widget

    def _button(self, parent, text, icon, command, kind='Tool'):
        btn = ttk.Button(parent, text=text, cursor='hand2', command=command, style=kind+'.TButton')
        return self._icon(btn, icon)

    def _heading(self, parent, text, icon):
        heading = ttk.Frame(parent)
        self._icon(ttk.Label(heading, style='Badge.TLabel'), icon, 'image').pack(side='left')
        ttk.Label(heading, text=text, style='Heading.TLabel').pack(side='left', padx=(self.px(10), 0))
        return heading

    def _entry(self, parent, variable, hint=''):
        entry = ttk.Entry(parent, textvariable=variable, width=5, font=self.theme.font(), style='Field.TEntry')
        if hint:
            tip = ttk.Label(entry, text=hint, style='Hint.TLabel', cursor='xterm')

            def update_hint(*_):
                if variable.get() or entry.instate(['focus']):
                    tip.place_forget()
                else:
                    tip.place(x=self.px(13), rely=0.5, anchor='w')

            tip.bind('<Button-1>', lambda _: entry.focus_set())
            entry.bind('<FocusIn>', update_hint)
            entry.bind('<FocusOut>', update_hint)
            variable.trace_add('write', update_hint)
            update_hint()
        return entry

    def _settings(self, parent, app):
        p = self.px
        card = ttk.Frame(parent, style='Card.TFrame', padding=(p(21), p(16), p(21), p(20)))
        card.pack(fill='x', pady=(0, p(16)))
        card.columnconfigure(1, weight=1)
        heading_gap = (0, p(16))
        self._heading(card, '项目设置', 'settings').grid(
            row=0, column=0, columnspan=2, sticky='w', pady=heading_gap)
        self.mode = self._button(card, '深色模式', 'mode', self._toggle_theme, 'Mode')
        self.mode.grid(row=0, column=2, columnspan=2, sticky='e', pady=heading_gap)
        gap = (0, p(12))
        for row, label in enumerate(('导出目录', '输出目录', '起始页'), 1):
            ttk.Label(card, text=label, style='Field.TLabel').grid(
                row=row, column=0, padx=(0, p(20)), pady=gap if row < 3 else 0, sticky='w')
        self.export_entry = self._entry(card, app.round_var, '选择或粘贴目录路径，扫描包含子目录')
        self.export_entry.grid(row=1, column=1, sticky='nsew', pady=gap)
        button_gap = (p(10), 0)
        self._button(card, '选择目录', 'folder', app.on_pick).grid(row=1, column=2, padx=button_gap, pady=gap)
        self.scan_button = self._button(card, '扫描', 'scan', app.on_scan)
        self.scan_button.grid(row=1, column=3, padx=button_gap, pady=gap)

        # 输出行独立排版，右侧的「选择目录」不受上方较窄的「扫描」列限制。
        output = ttk.Frame(card)
        output.grid(row=2, column=1, columnspan=3, sticky='ew', pady=gap)
        self._entry(output, app.out_var, '留空时与导出目录相同').pack(side='left', fill='both', expand=True)
        self._button(output, '选择目录', 'folder', app.on_pick_out).pack(side='right', padx=button_gap)

        numbers = ttk.Frame(card)
        numbers.grid(row=3, column=1, columnspan=3, sticky='ew')
        for col, var in enumerate((app.start_var, app.end_var)):
            numbers.columnconfigure(2*col, weight=1, uniform='count')
            hint = '默认最大页数' if col == 1 else ''
            self._entry(numbers, var, hint).grid(row=0, column=2*col, sticky='ew')
        ttk.Label(numbers, text='结束页', style='Field.TLabel').grid(row=0, column=1, padx=(p(32), p(16)))

    def _actions(self, parent, app):
        footer = ttk.Frame(parent, style='Page.TFrame')
        footer.pack(side='bottom', fill='x', pady=(self.px(18), 0))
        note = ttk.Label(footer, text='采集进度见操作日志', style='Caption.TLabel')
        self._icon(note, 'info').grid(row=0, column=0, sticky='w')
        footer.columnconfigure(0, weight=1)
        self.generate_button = self._button(footer, '生成采集代码', 'generate', app.on_generate, 'Primary')
        self.run_button = self._button(footer, '运行采集', 'run', app.on_run, 'Action')
        self.stop_button = self._button(footer, '停止采集', 'stop', app.on_stop, 'Stop')
        for col, button in enumerate((self.generate_button, self.run_button, self.stop_button), 1):
            button.grid(row=0, column=col, sticky='ns', padx=(self.px(12), 0))
        self.runnable = False
        self._running = False
        self._generating = False
        self._generating_cancelling = False
        self.set_running(False)

    def set_runnable(self, runnable):
        """自检通过后才允许点「运行采集」；运行中/生成中由 set_running / set_generating 统一控制禁用。"""
        self.runnable = bool(runnable)
        if not self.runnable:
            self.hide_result()
        if not self._running and not self._generating:
            self.run_button.state(['!disabled' if self.runnable else 'disabled'])
            self.run_button.configure(cursor='hand2' if self.runnable else 'arrow')

    def _sync_buttons(self, stopping=False):
        busy = self._running or self._generating
        self.generate_button.state(['disabled' if busy else '!disabled'])
        self.scan_button.state(['disabled' if busy else '!disabled'])
        can_run = (not busy) and self.runnable
        self.run_button.state(['!disabled' if can_run else 'disabled'])
        self.generate_button.configure(cursor='arrow' if busy else 'hand2')
        self.scan_button.configure(cursor='arrow' if busy else 'hand2')
        self.run_button.configure(cursor='hand2' if can_run else 'arrow')
        can_stop = (self._running and not stopping) or (self._generating and not self._generating_cancelling)
        if stopping:
            stop_text = '正在停止…'
        elif self._generating:
            stop_text = '取消中…' if self._generating_cancelling else '取消自检'
        else:
            stop_text = '停止采集'
        self.stop_button.state(['!disabled' if can_stop else 'disabled'])
        self.stop_button.configure(text=stop_text, cursor='hand2' if can_stop else 'arrow')

    def set_running(self, running, stopping=False):
        if running and not self._running:
            self.hide_result()
            self.text.see('end-1c')
            self.text.mark_set('run_start', 'end-1c')
            self.text.mark_gravity('run_start', 'left')
        self._running = bool(running)
        self._sync_buttons(stopping)

    def set_generating(self, busy):
        """生成/现场自检在后台线程进行时禁用操作按钮，但窗口保持可响应。"""
        if busy and not self._running and not self._generating:
            self.hide_result()
            self.text.see('end-1c')
        if self._generating and not busy and self.text.compare('end-1c', '!=', 'end-1c linestart'):
            self.append_log('\n')
        self._generating = bool(busy)
        if not busy:
            self._generating_cancelling = False
        self._sync_buttons()

    def set_generating_cancelling(self, cancelling=True):
        """取消请求已发出但后台子进程尚未退出：按钮继续禁用，停止按钮显示「取消中…」。"""
        self._generating_cancelling = bool(cancelling)
        self._sync_buttons()

    def _console(self, parent):
        p = self.px
        self.open_button = None
        card = ttk.Frame(parent, style='Card.TFrame', padding=(p(21), p(15), p(21), p(1)))
        card.pack(fill='both', expand=True)
        bar = ttk.Frame(card)
        bar.pack(fill='x')
        self._heading(bar, '操作日志', 'terminal').pack(side='left')
        self._button(bar, '清空', 'clear', lambda: self.text.delete('1.0', 'end'), 'Quiet').pack(side='right')
        self.focus_button = ttk.Button(bar, text='只看重点', command=self._toggle_details,
                                       style='Quiet.TButton', cursor='hand2')
        self.focus_button.pack(side='right', padx=(0, p(6)))
        body = ttk.Frame(card, style='Log.TFrame', padding=(p(14), p(10)))
        body.pack(fill='both', expand=True)
        self.text = LogText(body, width=1, height=1, wrap='word', font=self.theme.font(15),
                            relief='flat', highlightthickness=0, borderwidth=0, spacing2=p(2), spacing3=p(5), padx=p(1))
        scroll = ttk.Scrollbar(body, command=self.text.yview)

        def scroll_position(first, last):
            scroll.set(first, last)
            if float(first) <= 0 and float(last) >= 1:
                scroll.pack_forget()
            elif not scroll.winfo_manager():
                scroll.pack(side='right', fill='y', before=self.text, padx=(p(8), 0))

        self.text.configure(yscrollcommand=scroll_position)
        self.text.pack(fill='both', expand=True)
        self.text.apply_theme(self.theme)
        empty = ttk.Label(body, text='操作信息会显示在这里', style='Empty.TLabel')
        self._icon(empty, 'empty', 'top')

        def fit_empty(event):
            empty.configure(compound='top' if event.height >= p(115) else 'text')

        def show_empty(event=None):
            if self.text.compare('end-1c', '==', '1.0'):
                self.hide_result()
                empty.place(relx=.5, rely=.5, anchor='center')
            else:
                empty.place_forget()
            self.text.edit_modified(False)

        body.bind('<Configure>', fit_empty)
        self.text.bind('<<Modified>>', show_empty)
        show_empty()

    def _at_log_end(self):
        # 长行换行或移除内嵌按钮时，Tk 可能已经显示末行，但滚动比例还没更新到 1。
        return self.text.yview()[1] >= 1.0 or self.text.bbox('end-1c') is not None

    def append_log(self, text, *, tag=None):
        """追加前已在底部才跟随；上翻时由 Text 保持当前阅读位置。"""
        follow = self._at_log_end()
        self.text.append(text, tag=tag, selftest=self._generating)
        self.trim_log()
        if follow:
            self.text.see('end-1c')

    def _toggle_details(self):
        follow = self._at_log_end()
        focused = self.text.tag_cget('detail', 'elide') != '1'
        self.text.tag_configure('detail', elide=focused)
        self.focus_button.configure(text='显示全部' if focused else '只看重点')
        if follow:
            self.text.see('end-1c')

    def hide_result(self):
        if self.open_button is not None:
            # 清空日志时，Text 会先销毁内嵌窗口。
            if self.open_button.winfo_exists():
                self.text.delete(str(self.open_button))
            self.open_button.destroy()
            self.open_button = None

    def show_result(self, path, command):
        """只在本次日志的最后一个保存路径旁放一个按钮，随文本换行和滚动。"""
        follow = self._at_log_end()
        self.hide_result()
        name = str(path)
        pos = self.text.search(name, 'end-1c', stopindex='run_start', backwards=True, nocase=True)
        if not pos or self.text.get(pos, f'{pos} lineend').rstrip().casefold() != name.casefold():
            # 日志可能被清空，或刚写完文件就停止，来不及打印路径。
            self.text.append(f'保存到：{name}\n')
            pos = 'end-2c'
        self.open_button = ttk.Button(self.text, text='打开', style='Open.TButton',
                                      cursor='hand2', command=command)
        self.text.window_create(f'{pos} lineend', window=self.open_button, padx=self.px(10))
        if follow:
            self.text.see('end-1c')

    def trim_log(self, max_lines=None):
        """限制日志控件行数：超过上限后成批裁掉最早的旧行，避免长时间采集越写越卡。"""
        keep = self.MAX_LOG_LINES if max_lines is None else max_lines
        if keep <= 0:
            return
        try:
            line_count = int(self.text.index('end-1c').split('.')[0])
            if line_count > keep + self.TRIM_SLACK:
                cut = line_count - keep
                if self.open_button is not None:
                    try:
                        if int(self.text.index(str(self.open_button)).split('.')[0]) <= cut:
                            self.hide_result()
                    except tk.TclError:
                        self.open_button = None
                self.text.delete('1.0', f'{cut + 1}.0')
        except tk.TclError:
            pass

    def _toggle_theme(self):
        dark = not self.theme.dark
        self.theme.apply(dark)
        for widget, name in self.icons.items():
            widget.configure(image=self.theme.icons[dark][name])
        self.mode.configure(text='浅色模式' if dark else '深色模式')
        self.text.apply_theme(self.theme)
        if sys.platform == 'win32':
            # Windows 10/11 的原生标题栏也跟随主题。
            hwnd = ctypes.c_void_p(int(self.root.frame(), 0))
            value = ctypes.c_int(dark)
            ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(value), ctypes.sizeof(value))
