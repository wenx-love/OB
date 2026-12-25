"""普通 Python 本地 HTML 解析库；所有调用均使用显式导入。"""
from .dom import (
    html_anchor_for_title,
    html_best_anchor,
    html_class_tokens,
    html_find_date,
    html_find_heading,
    html_first_match,
    html_is_date_only,
    html_iter_elements,
    html_matches_sig,
    html_normalize_url,
    html_text_of,
    parse_html_dom,
)
from .records import (
    extract_html_rows,
)
from .page_info import (
    html_pagination_current,
    html_pagination_links,
    html_pagination_pages,
    html_total_count,
)
from .infer import (
    infer_html_list_spec,
)

__all__ = [
    'html_anchor_for_title',
    'html_best_anchor',
    'html_class_tokens',
    'html_find_date',
    'html_find_heading',
    'html_first_match',
    'html_is_date_only',
    'html_iter_elements',
    'html_matches_sig',
    'html_normalize_url',
    'html_text_of',
    'parse_html_dom',
    'extract_html_rows',
    'html_pagination_current',
    'html_pagination_links',
    'html_pagination_pages',
    'html_total_count',
    'infer_html_list_spec',
]
