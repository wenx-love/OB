"""本地数据层：格式解析只产出事实，跨记录检查由 validation 负责。"""
from dataclasses import dataclass
from enum import StrEnum


class Confidence(StrEnum):
    VERIFIED = '已验证'
    INFERRED = '推测'
    UNKNOWN = '无法确定'


class DataError(ValueError):
    """可展示给用户的失败原因。不要拼入文件内容或底层异常原文。"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Diagnostic:
    code: str
    message: str
    level: str = 'warning'


@dataclass(frozen=True)
class ParseResult:
    format: str
    rows: list[dict]
    evidence: str
    confidence: Confidence = Confidence.VERIFIED
    total: int | None = None
    total_pages: int | None = None
    page_size: int | None = None
    start_page: int | None = None
    end_page: int | None = None
    completed: bool | None = None
    diagnostics: tuple[Diagnostic, ...] = ()
    saved_count_check: str | None = None
    page_counts: tuple[int, ...] | None = None
    run_status: str | None = None
    stop_reason: str | None = None


@dataclass(frozen=True)
class Quality:
    count_check: str
    duplicates: int
    duplicate_key: str | None
    diagnostics: tuple[Diagnostic, ...]


@dataclass(frozen=True)
class Preview:
    """界面只持有展示用的少量文本，不保留整份数据。"""
    format: str
    confidence: Confidence
    evidence: str
    row_count: int
    field_count: int
    total: int | None
    total_pages: int | None
    page_size: int | None
    quality: Quality
    columns: tuple[str, ...]
    rows: tuple[tuple[str, ...], ...]
