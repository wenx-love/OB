"""按实际入库的记录核对分页进度。此模块也会嵌入独立项目。"""
import hashlib
import json


PAGE_ERRORS = {
    'repeated_pages': '本页记录与之前的页面重复，没有新增记录。',
    'unexpected_empty': '仍有后续记录或页数未到，当前页却为空。',
    'no_list': '没有解析出预期的记录列表。',
    'invalid_row': '存在非对象记录或没有有效内容的记录。',
    'page_gap': '页码不连续，不能确认中间页已保存。',
    'count_conflict': '已保存条数与声明总数矛盾。',
    'total_changed': '不同页面声明的总数不一致。',
    'end_conflict': '末页标记与已知页数或后续记录标记矛盾。',
    'page_loop': '下一页指回已处理的页面，无法确认到达末页。',
    'head_missing': '认不出回到第 1 页的链接，开始采集那一页之前的内容没有抓。',
    'missing_cursor': '仍有后续记录，但没有下一页游标。',
    'missing_paging': '仍有后续记录，但没有可核验的分页方式。',
    'page_limit': '达到安全页数上限，未确认到达末页。',
    'invalid_progress': '已有结果的页码、记录数或进度标记不一致。',
    'error_document': '返回结果带有错误标记，不能作为正常记录保存。',
    'missing_sample': '自检没跑完两页，无法核实翻页结果。',
    'no_page_evidence': '缺少实际分页记录，不能确认第二页有新增数据。',
    'unfinished': '文件记录的任务尚未完成。',
}

FINISHED_STATES = ('range_complete', 'source_end')
END_REASONS = ('no_next', 'last_page', 'cursor_end', 'page_count', 'record_count', 'empty_page')
PAGE_NOTICES = {
    'repeated_pages': '整页没有新增记录',
    'partial_overlap': '部分记录与前页重叠，本页仍有新增记录',
    'filtered_rows': '已过滤非对象记录',
    'total_changed': '声明总数发生变化，保留首次总数',
    'pages_changed': '声明页数发生变化',
    'partial_parse': '提取的记录数与原始记录数不一致',
    'ignored_total': '识别的总数小于本页条数，已忽略',
    'total_limited': '声明总数超过站点可翻页范围，已按页面显示页数结束',
    'head_missing': '认不出回到第 1 页的链接，本页之前的内容没有抓',
}


def usable_row(row):
    """0 和 False 是有效值，空对象、空白字符串不算记录。"""
    def present(value):
        if isinstance(value, dict):
            return any(present(x) for x in value.values())
        if isinstance(value, list):
            return any(present(x) for x in value)
        return bool(value.strip()) if isinstance(value, str) else value is not None

    return isinstance(row, dict) and present(row)


def record_keys(rows, key_path='', *, infer=True):
    """页内有可靠标识时忽略顺序和其他字段的变化，否则按完整记录比对。"""
    if key_path:
        values = []
        for row in rows:
            value = row
            for part in key_path.split('.'):
                value = value.get(part) if isinstance(value, dict) else None
            if type(value) not in (int, str) or not str(value).strip():
                break
            values.append(str(value).strip())
        if len(values) == len(rows):
            return {('key', value) for value in values}
    for name in (() if key_path or not infer else ('id', 'ID', 'url', 'URL')):
        values = [str(r[name]).strip() for r in rows if type(r.get(name)) in (str, int)]
        if len(values) == len(rows) and all(values) and len(set(values)) == len(rows):
            return {(name.lower(), value) for value in values}
    return {('row', hashlib.sha256(json.dumps(r, sort_keys=True, separators=(',', ':')).encode()).digest())
            for r in rows}


def valid_page_counts(counts, start, end, saved, repeats=()):
    return (isinstance(counts, list) and type(start) is int and type(end) is int
            and 1 <= start <= end and len(counts) == end - start + 1
            and all(type(n) is int and (n > 0 or n == 0 and page > start and page in repeats)
                    for page, n in enumerate(counts, start)) and sum(counts) == saved)


def _repeat_pages(notices, start, end):
    """先验证全部提示，再允许已确认去重的页对应 0 条保存记录。"""
    if not isinstance(notices, list):
        return None
    repeats = set()
    for note in notices:
        if (not isinstance(note, dict) or type(note.get('code')) is not str or note['code'] not in PAGE_NOTICES
                or type(note.get('page')) is not int or type(start) is not int or type(end) is not int
                or not start <= note['page'] <= end
                or any(type(v) is not int or v < 0 for k, v in note.items() if k != 'code')):
            return None
        if note['code'] == 'repeated_pages':
            repeats.add(note['page'])
    return repeats


def valid_progress(meta, saved):
    """新字段逐项校验，老结果没有页边界时不反推。"""
    start, end = meta.get('startPage'), meta.get('endPage')
    if 'savedCount' in meta and (type(meta['savedCount']) is not int or meta['savedCount'] != saved):
        return False
    notices = meta.get('pageWarnings', [])
    repeats = _repeat_pages(notices, start, end)
    if repeats is None:
        return False
    capped = any(item['code'] == 'total_limited' for item in notices)
    if 'pageCounts' in meta and not valid_page_counts(meta['pageCounts'], start, end, saved, repeats):
        return False
    if 'runStatus' not in meta:
        return 'stopReason' not in meta
    status, reason = meta['runStatus'], meta.get('stopReason')
    total, pages, more = meta.get('totalCount'), meta.get('totalPages'), meta.get('hasMore')
    if (type(start) is not int or type(end) is not int or not 1 <= start <= end
            or meta.get('completed') is not (status in FINISHED_STATES)
            or more is not None and type(more) is not bool
            or pages is not None and (type(pages) is not int or pages < 1)
            or total is not None and (type(total) is not int or total < 0)
            or type(reason) is not str or type(meta.get('savedCount')) is not int):
        return False
    if status == 'incomplete':
        # 矛盾本身可能就是停止原因，仍允许保存最后一份数据。
        return reason in PAGE_ERRORS
    if status == 'in_progress':
        # 采集中可以暂时超过声明值。末页再核对，不因中途的总数漂移丢掉新行。
        return not reason and more is not False
    if pages is not None and end > pages or total is not None and saved > total:
        return False
    if more and (pages == end or start == 1 and total == saved):
        return False
    if status == 'range_complete' and reason == 'requested_end':
        return True
    if status == 'range_complete' and reason == 'single_sample':
        return start == end and not more and pages is None and total is None
    if reason not in END_REASONS or more or pages is not None and pages != end:
        return False
    if reason == 'page_count' and pages is None or reason == 'record_count' and total is None:
        return False
    if start > 1:
        return status == 'range_complete'
    return status == 'source_end' and (total in (None, saved) or (capped and total is not None and saved < total))


def checkpoint_prefix(previous):
    """仅当保留的行数正好落在已有的页边界时，允许恢复截短的断点。"""
    start, end = previous.get('startPage'), previous.get('endPage')
    counts, rows = previous.get('pageCounts'), previous.get('rows')
    if (type(start) is not int or type(end) is not int or not isinstance(counts, list)
            or not isinstance(rows, list) or not 1 <= start <= end < start + len(counts) - 1
            or type(previous.get('savedCount')) is not int):
        return None
    original_end = start + len(counts) - 1
    notices = previous.get('pageWarnings', [])
    repeats = _repeat_pages(notices, start, original_end)
    if repeats is None or not valid_page_counts(counts, start, original_end, previous['savedCount'], repeats):
        return None
    prefix = counts[:end - start + 1]
    if sum(prefix) != len(rows):
        return None
    result = dict(previous, pageCounts=prefix, savedCount=len(rows), runStatus='in_progress',
                  completed=False, stopReason='', countCheck='pending', hasMore=True)
    # 尾页的位置不是截断点的位置。旧的静态页可从对应 HTML 恢复，游标不可猜测。
    result['pageWarnings'] = [item for item in notices if item['page'] <= end]
    if not result['pageWarnings']:
        result.pop('pageWarnings')
    for name in ('pageUrl', 'nextPageUrl', 'nextCursor'):
        result.pop(name, None)
    return result if valid_progress(result, len(rows)) else None


def repeated_page(rows, counts, key_path='', *, infer=False):
    """重新核对结果里的实际页边界，返回首个没有新增记录的页偏移。"""
    offset, seen = 0, set()
    for index, count in enumerate(counts):
        if not count:  # 已在 pageWarnings 中标明的去重空页
            continue
        keys = record_keys(rows[offset:offset + count], key_path, infer=infer)
        if keys <= seen:
            return index
        seen.update(keys)
        offset += count
    return None


class PageProgress:
    """自检要求每页有新增。正式任务按分页依据继续，并单独记录每页的质量问题。"""

    def __init__(self, start, end, limit, *, sample=False, key_path=''):
        self.start = start
        self.end = end
        self.limit = limit
        self.sample = sample
        self.key_path = key_path
        self.last = start - 1
        self.saved = 0
        self.counts = []
        self.seen = set()
        self.warnings = []
        self.duplicate_streak = 0
        self.more = None
        self.pages = 0
        self.status = 'in_progress'
        self.reason = ''

    def restore(self, previous):
        rows = previous['rows']
        last = previous['endPage']
        counts = previous.get('pageCounts')
        if (not valid_progress(previous, len(rows)) or not all(isinstance(r, dict) for r in rows)
                or type(last) is not int or last < self.start or previous.get('startPage') != self.start):
            return False
        self.last = last
        self.saved = len(rows)
        # 旧文件没有页边界，不能用配置的 pageSize 猜各页实际行数。
        self.counts = list(counts) if counts else None
        self.more = previous.get('hasMore')
        self.pages = previous.get('totalPages') or 0
        self.warnings = list(previous.get('pageWarnings', ()))
        if type(self.pages) is not int or self.pages < 0:
            return False
        offset = 0
        for n in counts or [len(rows)]:
            keys = record_keys(rows[offset:offset + n], self.key_path, infer=self.sample)
            self.duplicate_streak = self.duplicate_streak + 1 if not n else 0
            self.seen.update(keys)
            offset += n
        return True

    @property
    def completed(self):
        return self.status in FINISHED_STATES

    @property
    def stopped(self):
        return self.status != 'in_progress'

    def warn(self, page, code, **numbers):
        self.warnings.append(dict(page=page, code=code, **numbers))

    def metadata(self):
        result = {'runStatus': self.status, 'stopReason': self.reason, 'savedCount': self.saved,
                  'completed': self.completed, 'hasMore': self.more}
        if self.counts is not None:
            result['pageCounts'] = list(self.counts)
        if self.pages:
            result['totalPages'] = self.pages
        if self.warnings:
            result['pageWarnings'] = list(self.warnings)
        return result

    def fail(self, code):
        self.status, self.reason = 'incomplete', code
        # 当前页没有提交时，不能把它的提示挂在上一页的断点上。
        self.warnings = [item for item in self.warnings if item['page'] <= self.last]

    def _has_gaps(self):
        for notice in self.warnings:
            if notice['code'] in ('repeated_pages', 'partial_parse'):
                self.fail('repeated_pages' if notice['code'] == 'repeated_pages' else 'no_list')
                return True
            if notice['code'] == 'head_missing' and not self.sample:   # 自检只核对能不能翻页，不因起点缺失拦住运行
                self.fail('head_missing')
                return True
        return False

    def finish(self, reason, total):
        if self.start == 1 and total is not None and self.saved != total:
            if (reason == 'page_count' and self.pages and self.last == self.pages
                    and self.saved < total and not self._has_gaps()):
                self.warn(self.last, 'total_limited', expected=total, actual=self.saved)
                self.status, self.reason, self.more = 'source_end', reason, False
                return
            self.fail('count_conflict')
            return
        if self._has_gaps():
            return
        self.status = 'source_end' if self.start == 1 else 'range_complete'
        self.reason = reason
        self.more = False

    def empty(self, page, *, explicit, total, pages=0, more=None):
        # 空页本身绝不算作已保存的一页。
        if page != self.last + 1:
            self.fail('page_gap')
        elif not explicit:
            self.fail('no_list')
        elif self.more or more or max(self.pages, pages) >= page or (self.start == 1 and total is not None and self.saved < total):
            self.fail('unexpected_empty')
        else:
            self.finish('empty_page', total)

    def accept(self, page, rows, *, total, pages=0, more=None, terminal='', problem='', pageable=True,
               estimated_end=0):
        """返回是否应提交本页记录；有新数据但终止依据矛盾时保留记录并标为未完成。"""
        if page != self.last + 1:
            self.fail('page_gap')
            return False
        if not all(usable_row(row) if self.sample else isinstance(row, dict) for row in rows):
            self.fail('invalid_row')
            return False
        # 只有自检推断 id/url。正式任务无自定义去重键时不把同 id 的不同内容删掉。
        keys = record_keys(rows, self.key_path, infer=self.sample)
        overlap = len(keys & self.seen)
        duplicate = overlap == len(keys)
        if duplicate:
            self.duplicate_streak += 1
            bound = pages or self.pages or estimated_end
            if (self.sample or not self.saved or terminal or problem or self.duplicate_streak >= 3
                    or not (more or bound > page or self.end > page)):
                self.fail(problem or 'repeated_pages')
                return False
            self.warn(page, 'repeated_pages')
        else:
            self.duplicate_streak = 0
            if overlap:
                self.warn(page, 'partial_overlap', count=overlap)
        self.seen.update(keys)
        self.last = page
        self.saved += len(rows)
        if self.counts is not None:
            self.counts.append(len(rows))
        if pages and self.pages and pages != self.pages:
            self.warn(page, 'pages_changed', expected=self.pages, actual=pages)
        self.pages = pages or self.pages
        expected_more = self.pages > page or (self.start == 1 and total is not None and self.saved < total)
        self.more = True if expected_more else more
        if not self.sample and not problem:
            # 沿用正式采集的停止依据。推算页数不覆盖明确的下一页或用户指定范围。
            if more and self.pages and page >= self.pages:
                self.warn(page, 'pages_changed', expected=self.pages, actual=page + 1)
                self.pages = 0
            at_end = bool(terminal or self.pages and page >= self.pages and not more)
            at_estimate = bool(estimated_end and page >= estimated_end and not self.end and not self.pages and not more)
            at_range = bool(self.end and page >= self.end)
            if terminal and self.pages and self.pages != page:
                self.fail('end_conflict')
            elif at_end or at_estimate or at_range:
                if total is not None and (self.saved > total or self.start == 1 and self.saved == total and self.more):
                    self.fail('count_conflict')
                elif at_end:
                    self.finish(terminal or 'page_count', total)
                elif self.start == 1 and total == self.saved and not more:
                    self.finish('record_count', total)
                elif at_estimate:
                    self.fail('count_conflict')
                elif not self._has_gaps():
                    self.status, self.reason = 'range_complete', 'requested_end'
            elif page >= self.limit:
                self.fail('page_limit')
            elif not pageable and not self.end and not estimated_end and not self.pages:
                if self.more or total is not None:
                    self.fail('missing_paging')
                else:
                    self.status, self.reason = 'range_complete', 'single_sample'
            return True
        if problem:
            self.fail(problem)
        elif total is not None and self.saved > total:
            self.fail('count_conflict')
        elif (terminal and (more or self.pages > page)
              or self.pages and (page > self.pages or page == self.pages and more)
              or self.start == 1 and total == self.saved and self.more):
            self.fail('end_conflict')
        elif terminal:
            self.finish(terminal, total)
        elif self.pages and page == self.pages:
            self.finish('page_count', total)
        elif self.start == 1 and total == self.saved:
            self.finish('record_count', total)
        elif self.end and page >= self.end:
            self.status, self.reason = 'range_complete', 'requested_end'
        elif not pageable:
            if (self.sample or not self.end) and not self.more and self.last == self.start and total is None:
                self.status, self.reason = 'range_complete', 'single_sample'
            else:
                self.fail('missing_paging')
        elif page >= self.limit:
            self.fail('page_limit')
        return True
