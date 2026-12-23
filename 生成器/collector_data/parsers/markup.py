"""本地标记文档。只读文本和元素，不加载引用的资源。"""
import re
import xml.etree.ElementTree as ET

from ..html_engine import (extract_html_rows, html_pagination_pages, html_total_count,
                       infer_html_list_spec, parse_html_dom)

from ..schema import Confidence, DataError, ParseResult
from .structured import metadata


def parse_html(text: str) -> ParseResult:
    root = parse_html_dom(text)
    spec = infer_html_list_spec(text, root=root)
    if not spec:
        raise DataError('no_list', '未找到可确认的重复列表结构，请选择包含记录的 HTML 文件。')
    rows = extract_html_rows(text, spec, root=root, deduplicate=False)
    if not rows:
        raise DataError('unreadable_list', '检测到了列表容器，但没有解析出记录。')
    tag = spec['container']['tag']
    return ParseResult('HTML', rows, f'根据重复的 <{tag}> 元素推测；页数为页面提示',
                       Confidence.INFERRED, total=html_total_count(text, root=root),
                       total_pages=html_pagination_pages(text, root=root) or None)


def _name(node):
    return node.tag.rsplit('}', 1)[-1]


def _record(node):
    if len(node):
        fields = {}
        for child in node:
            name = _name(child)
            if name in fields or len(child):
                raise DataError('xml_structure', 'XML 记录包含重复列或嵌套元素，无法作为单层表格读取。')
            fields[name] = (child.text or '').strip()
        return fields, False
    value = (node.text or '').strip()
    if not value:
        raise DataError('invalid_row', 'XML 中存在空记录，未将其当作空列表。')
    if value.startswith('<'):
        # 每个 record 是独立边界。保留重复记录；不能把多个列表项合并成一行。
        rows = extract_html_rows('<ul>' + value + '</ul>', {'container': {'tag': 'li'}},
                                 deduplicate=False)
        if len(rows) != 1:
            raise DataError('xml_fragment', 'XML 记录中的 HTML 不能唯一对应一条列表项。')
        return rows[0], True
    return {'文本': value}, False


def parse_xml(text: str) -> ParseResult:
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)\b', text, re.I):
        raise DataError('xml_dtd', '不支持带 DTD 或自定义实体声明的 XML。')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        line, column = exc.position
        raise DataError('invalid_xml', f'XML 格式错误：第 {line} 行，第 {column + 1} 列。') from None
    containers = [node for node in root.iter() if _name(node).lower() in ('recordset', 'rows')]
    if len(containers) > 1:
        raise DataError('ambiguous_list', 'XML 有多个记录集，请单独选择一个记录集。')
    if not containers and not any(_name(c).lower() in ('record', 'row') for c in root):
        raise DataError('no_list', 'XML 中未识别到记录集。')
    container = containers[0] if containers else root
    meta = {_name(c): (c.text or '').strip() for c in root if not len(c)}
    rows, fragment = [], False
    for child in container:
        if _name(child).lower() not in ('record', 'row'):
            if containers:
                raise DataError('xml_structure', '记录集内存在未识别的行元素。')
            continue
        row, is_html = _record(child)
        rows.append(row)
        fragment |= is_html
    return ParseResult('XML', rows, '记录内的 HTML 列表项' if fragment else '显式 XML 记录集',
                       Confidence.INFERRED if fragment else Confidence.VERIFIED, **metadata(meta))
