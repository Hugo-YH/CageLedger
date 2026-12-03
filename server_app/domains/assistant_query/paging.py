"""Short-lived references to an authorized query and its result presentation."""

import json
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from secrets import token_hex
from threading import Lock
from time import monotonic

from .model import QueryError, ReadAccess

PAGE_LIFETIME_SECONDS = 30 * 60
MAX_PAGE_REFERENCES = 256
MAX_PAGE_REQUEST_BYTES = 32 * 1024


class PageExpired(QueryError):
    """The process no longer has the original query."""


@dataclass(frozen=True)
class PageReference:
    request_json: str
    access: ReadAccess
    present: Callable[[dict], dict] | None
    expires_at: float
    record_keys: tuple = ()
    dialogue_scope: bool = False


_references: OrderedDict[str, PageReference] = OrderedDict()
_lock = Lock()


def remember_query(request, access, present, *, record_keys=(), dialogue_scope=False):
    request_json = json.dumps(request, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if len(request_json.encode()) + len(json.dumps(record_keys, ensure_ascii=False).encode()) > MAX_PAGE_REQUEST_BYTES:
        return None
    token = token_hex(16)
    with _lock:
        now = monotonic()
        while _references:
            oldest = next(iter(_references.values()))
            if oldest.expires_at > now and len(_references) < MAX_PAGE_REFERENCES:
                break
            _references.popitem(last=False)
        _references[token] = PageReference(
            request_json, access, present, now + PAGE_LIFETIME_SECONDS, tuple(record_keys), dialogue_scope
        )
    return token


def read_reference(token, access, *, dialogue_scope=False):
    if not isinstance(token, str) or len(token) != 32:
        raise QueryError("查询分页标识无效")
    with _lock:
        reference = _references.get(token)
        if reference and reference.expires_at <= monotonic():
            del _references[token]
            reference = None
    if reference is None or reference.access.account_id != access.account_id:
        raise PageExpired("这组查询结果已过期，请重新提问。")
    if reference.access != access:
        raise PermissionError("查询数据范围已变化，请重新提问。")
    if reference.dialogue_scope != dialogue_scope:
        raise QueryError("请使用本次操作对应的查询标识。")
    return reference
