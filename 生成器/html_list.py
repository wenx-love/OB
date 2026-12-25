"""兼容原 html_list 导入；列表处理在 collector_data.html_engine 中静态定义。"""
from collector_data.components import html_source

from collector_data.html_engine import (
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
    extract_html_rows,
    html_pagination_current,
    html_pagination_links,
    html_pagination_pages,
    html_total_count,
    infer_html_list_spec,
)


def __getattr__(name):
    if name == 'HTML_LIB':
        return html_source()
    raise AttributeError(name)
