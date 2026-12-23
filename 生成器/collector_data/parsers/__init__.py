"""按显式注册的文件类型分派，解析错误不会退回纯文本伪装成功。"""
from collections.abc import Callable
import re

from ..schema import DataError, ParseResult
from ..storage import decode_sample
from .database import parse_sqlite
from .markup import parse_html, parse_xml
from .structured import parse_csv, parse_json, parse_jsonl, parse_text


class ParserRegistry:
    def __init__(self):
        self._handlers: dict[str, Callable[[str], ParseResult]] = {}
        self._binary: dict[str, Callable[[bytes], ParseResult]] = {}

    def _new_key(self, suffix: str) -> str:
        key = suffix.lower()
        if not re.fullmatch(r'\.[a-z0-9]+', key) or key in self._handlers or key in self._binary:
            raise ValueError('扩展名无效或重复')
        return key

    def register(self, suffix: str, handler: Callable[[str], ParseResult]):
        self._handlers[self._new_key(suffix)] = handler

    def register_binary(self, suffix: str, handler: Callable[[bytes], ParseResult]):
        self._binary[self._new_key(suffix)] = handler

    @property
    def patterns(self):
        return tuple('*' + suffix for suffix in (*self._handlers, *self._binary))

    def parse_bytes(self, raw: bytes, suffix: str) -> ParseResult:
        key = suffix.lower()
        if key in self._binary:
            return self._binary[key](raw)
        if key not in self._handlers:
            raise DataError('unsupported', '暂不支持此文件类型，请选择列表数据文件。')
        return self.parse(decode_sample(raw), key)

    def parse(self, text: str, suffix: str) -> ParseResult:
        key = suffix.lower()
        head = text.lstrip()[:100].lower()
        if not head:
            raise DataError('empty_file', '文件没有内容，无法确认列表是否为空。')
        # 旧版输出可能把 XML、HTML 或 JSON 保存为 .txt。
        if key == '.txt':
            if head.startswith(('<!doctype html', '<html')):
                key = '.html'
            elif head.startswith(('<?xml', '<datastore', '<recordset', '<rows')):
                key = '.xml'
            elif head.startswith('{') or re.match(r'\[\s*(?:\{|\])', head):
                key = '.json'
        handler = self._handlers.get(key)
        if handler is None:
            raise DataError('unsupported', '暂不支持此文件类型，请选择列表数据文件。')
        try:
            return handler(text)
        except DataError:
            raise
        except (RecursionError, ValueError, OverflowError):
            raise DataError('format_limit', '文件结构过深或字段值超出可预览范围。') from None


PARSERS = ParserRegistry()
PARSERS.register('.json', parse_json)
PARSERS.register('.jsonl', parse_jsonl)
PARSERS.register('.csv', parse_csv)
PARSERS.register('.xml', parse_xml)
PARSERS.register('.html', parse_html)
PARSERS.register('.htm', parse_html)
PARSERS.register('.txt', parse_text)
for extension in ('.db', '.sqlite', '.sqlite3'):
    PARSERS.register_binary(extension, parse_sqlite)
