"""采集器窗口的配色、图标和可缩放的 ttk 控件外观。"""
import math
from pathlib import Path
import tkinter as tk
from tkinter import ttk


LIGHT = dict(
    page="#eff6fc", card="#ffffff", line="#dae8f3", field="#f9fcff", border="#cddfec",
    text="#152f49", label="#324f68", muted="#546e87", hint="#5e758c", thumb="#bfd5e7",
    accent="#8bceff", active="#72c1ff", on_accent="#0c385e", focus="#2989d4",
    tint="#e7f4ff", hover="#d3ecff", blue="#17629e", selection="#c3e5ff",
    log="#f5faff", disabled="#e3ecf5", inactive="#708499",
    danger="#b43146", stop="#ffebee", stop_hover="#ffdade",
)
DARK = dict(
    page="#101c2a", card="#19293b", line="#293e53", field="#122133", border="#395269",
    text="#eef7ff", label="#d1e4f6", muted="#abc2d7", hint="#92abc2", thumb="#49667f",
    accent="#83c8ff", active="#a1d6ff", on_accent="#0c385e", focus="#69baff",
    tint="#233f59", hover="#2c5171", blue="#9dd6ff", selection="#295679",
    log="#122133", disabled="#213245", inactive="#849bb0",
    danger="#ffabb5", stop="#492e3b", stop_hover="#613746",
)


def _blend(a, b, amount):
    if amount <= 0:
        return a
    if amount >= 1:
        return b
    rgb = [round(int(a[i:i+2], 16) * (1 - amount) + int(b[i:i+2], 16) * amount)
           for i in (1, 3, 5)]
    return '#%02x%02x%02x' % tuple(rgb)


class Theme:
    def __init__(self, root):
        self.root = root
        self.scale = round(root.winfo_fpixels('1i') / 96, 2)
        self.style = ttk.Style(root)
        self.tiles = []  # Tk 只保存图片名，Python 需要保留 PhotoImage 引用。
        self.icons = {}
        self._load_icons()
        self.apply(False)

    def px(self, value):
        return round(self.scale * value)

    def font(self, size=14, weight="normal"):
        return ("Microsoft YaHei UI", -self.px(size), weight)

    def _load_icons(self):
        # 每张图分浅色、深色两行，按系统缩放选择最接近的原生像素尺寸。
        dpi = min((100, 125, 150, 175, 200, 250), key=lambda x: abs(x - self.scale * 100))
        sheet = tk.PhotoImage(master=self.root, file=Path(__file__).parent / 'icons' / f'{dpi}.png')
        names = ('settings', 'terminal', 'scan', 'folder', 'mode', 'clear', 'info', 'generate', 'run', 'stop')
        areas = {'logo': (0, 48, 48), 'empty': (48, 120, 72)}
        areas.update({name: (168 + 24*i, 24, 24) for i, name in enumerate(names)})

        def crop(x, y, w, h):
            box = tuple(v * dpi // 100 for v in (x, y, x+w, y+h))
            return sheet.copy(from_coords=box)

        for dark, y in ((False, 0), (True, 72)):
            self.icons[dark] = {}
            for name, (x, w, h) in areas.items():
                icon = crop(x, y, w, h)
                if name in ('scan', 'generate', 'run', 'stop'):
                    # 操作图标下方是对应的禁用态，交给 ttk 随按钮状态切换。
                    icon = (icon, 'disabled', crop(x, y+h, w, h))
                self.icons[dark][name] = icon

    def _tile(self, radius, outside, fill, edge, thickness=1):
        # 只绘制小块圆角边框。ttk 保留四角、拉伸中间，调整窗口时不用重绘。
        r = self.px(radius)
        size = 2*r + 1
        small = tk.PhotoImage(master=self.root, width=size, height=size)

        def pixel(x, y):
            depth = r + 0.5 - math.hypot(x-r, y-r)
            inner = _blend(edge, fill, depth - self.px(thickness))
            return _blend(outside, inner, depth)
        small.put(' '.join('{' + ' '.join(pixel(x, y) for x in range(size)) + '}'
                           for y in range(size)))
        # Windows 的 Tk 逐块平铺中心区域，提前扩展，避免逐像素绘制大面积背景。
        image = tk.PhotoImage(master=self.root)
        parts = [(0, r, 0, r), (r, r+1, r, r+96), (r+1, size, r+96, 2*r+96)]
        for x, x2, left, right in parts:
            for y, y2, top, bottom in parts:
                image.copy_replace(small, from_coords=(x, y, x2, y2), to=(left, top, right, bottom))
        self.tiles.append(image)
        return image

    def _shape(self, name, radius, outside, fill, edge, states=()):
        s = self.style
        base = self._tile(radius, outside, fill, edge)
        images = [(state, self._tile(radius, outside, bg, stroke, width))
                  for state, bg, stroke, width in states]
        element = name + '.surface'
        s.element_create(element, 'image', base, *images, border=self.px(radius), padding=0, width=1, height=1)
        # 沿用原生输入区、标签和键盘操作，只替换外框。
        widget = name.split('.')[-1]
        layout = s.layout(widget)[0][1]
        if widget == 'TButton':
            layout = layout['children'][0][1]  # 用圆角焦点边框代替虚线框
        elif widget == 'TLabel':
            # clam 的 border 在内容上层绘制，实心底片需要先于图标绘制。
            layout.pop('border', None)
        s.layout(name, [(element, layout)])

    def apply(self, dark):
        self.dark = dark
        self.colors = c = DARK if dark else LIGHT
        self.root.configure(background=c['page'])
        s = self.style
        name = 'collector-dark' if dark else 'collector-light'
        if name in s.theme_names():
            s.theme_use(name)
            return
        s.theme_create(name, parent='clam')
        s.theme_use(name)
        p = self.px
        page, card, field = c['page'], c['card'], c['field']
        s.configure('.', background=card, foreground=c['text'], font=self.font(), borderwidth=0)
        s.configure('Page.TFrame', background=page)
        s.configure('Title.TLabel', background=page, font=self.font(24, 'bold'))
        s.configure('Caption.TLabel', background=page, foreground=c['muted'], font=self.font(13))
        s.configure('Heading.TLabel', font=self.font(17, 'bold'))
        self._shape('Badge.TLabel', 10, card, c['tint'], c['tint'])
        s.configure('Badge.TLabel', padding=p(4))
        s.configure('Field.TLabel', foreground=c['label'])
        s.configure('Hint.TLabel', background=field, foreground=c['hint'])
        s.configure('Empty.TLabel', background=c['log'], foreground=c['muted'])
        self._shape('Card.TFrame', 17, page, card, c['line'])
        self._shape('Log.TFrame', 11, card, c['log'], c['log'])
        self._shape('Field.TEntry', 10, card, field, c['border'], [
            ('focus', field, c['focus'], 2), ('active', field, c['accent'], 1)])
        s.configure('Field.TEntry', padding=(p(13), p(10)), foreground=c['text'],
                    fieldbackground=field, insertcolor=c['text'], selectbackground=c['selection'],
                    selectforeground=c['text'])

        def button(kind, outside, pad, fill, ink, over, *, border=None, radius=10, size=14, bold=False):
            style = kind + '.TButton'
            pressed = _blend(over, ink, 0.09)
            self._shape(style, radius, outside, fill, border or fill, [
                ('disabled', c['disabled'], c['disabled'], 1),
                ('pressed', pressed, pressed, 1),
                ('focus', fill, c['focus'], 2),
                ('active', over, over, 1),
            ])
            s.configure(style, font=self.font(size, 'bold' if bold else 'normal'),
                        foreground=ink, width=0, anchor='center', padding=tuple(map(p, pad)))
            s.map(style, foreground=[('disabled', c['inactive'])])

        button('Tool', card, (14, 8), c['tint'], c['blue'], c['hover'])
        button('Quiet', card, (9, 4), card, c['muted'], c['tint'], size=13)
        button('Open', c['log'], (18, 5), c['accent'], c['on_accent'], c['active'], radius=8, bold=True)
        button('Mode', page, (15, 6), card, c['label'], c['hover'], border=c['line'], radius=18)
        button('Action', page, (19, 10), card, c['blue'], c['hover'], border=c['border'], bold=True)
        button('Primary', page, (19, 10), c['accent'], c['on_accent'], c['active'], bold=True)
        button('Stop', page, (19, 10), c['stop'], c['danger'], c['stop_hover'])
        s.layout('Vertical.TScrollbar', [('Vertical.Scrollbar.trough', {'sticky': 'ns', 'children': [
            ('Vertical.Scrollbar.thumb', {'sticky': 'nsew'})]})])
        s.configure('Vertical.TScrollbar', background=c['thumb'], troughcolor=c['log'], gripcount=0,
                    width=p(7), bordercolor=c['log'], lightcolor=c['log'], darkcolor=c['log'], arrowsize=p(7))
