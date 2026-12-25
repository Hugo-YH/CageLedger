import hashlib
import json
import sys
import threading
import time
from collections import deque
from contextlib import contextmanager

from server_app.performance import performance_snapshot, record_cache, record_stage
from server_app.runtime_logging import emit_event

CACHE_TTL_SECONDS = 15
CACHE_MAX_ENTRIES = 512
CACHE_MAX_BYTES = 64 * 1024 * 1024
CACHE_MAX_ITEM_BYTES = 16 * 1024 * 1024
DATA_CACHE_LOCK = threading.Lock()
DATA_CACHE = {}
CACHE_MISS = object()
_GENERATION = 0
_INVALIDATIONS = deque(maxlen=512)
_BUILD_LOCKS = {}
_BUILD_LOCKS_LOCK = threading.Lock()
_SEQUENCE_TYPES = list | tuple | set | frozenset


def cache_generation():
    """Capture before reading; publication checks the writer's explicit dependencies."""
    with DATA_CACHE_LOCK:
        return _GENERATION


@contextmanager
def cache_build_lock(key, conn):
    """Only a pure computation over already-read immutable inputs may pass None."""
    if conn is not None and conn.in_transaction:
        yield
    else:
        with _BUILD_LOCKS_LOCK:
            entry = _BUILD_LOCKS.get(key)
            lock, users = entry if entry is not None else (threading.RLock(), 0)
            _BUILD_LOCKS[key] = (lock, users + 1)
        started = time.perf_counter()
        try:
            with lock:
                record_stage("cache.wait", (time.perf_counter() - started) * 1000)
                yield
        finally:
            with _BUILD_LOCKS_LOCK:
                _, users = _BUILD_LOCKS[key]
                if users == 1:
                    del _BUILD_LOCKS[key]
                else:
                    _BUILD_LOCKS[key] = (lock, users - 1)


def cache_get(key, default=None, *, connection=None, accept=None):
    if connection is not None and connection.in_transaction is True:
        # A transaction must see its own writes, not another connection's
        # committed projection. Such reads are never published to the cache.
        record_cache("miss")
        return default
    with DATA_CACHE_LOCK:
        entry = DATA_CACHE.get(key)
        if not entry:
            record_cache("miss")
            return default
        if entry["expiresAt"] <= time.monotonic():
            DATA_CACHE.pop(key, None)
            record_cache("expired")
            return default
        value = entry["value"]
    # A bounded slot can hold a different query. Count only usable values
    # as hits and keep caller checks outside the shared cache lock.
    if accept is not None and not accept(value):
        record_cache("miss")
        return default
    record_cache("hit")
    return value


def cache_set(key, value, ttl_seconds=CACHE_TTL_SECONDS, *, expected_generation=None):
    with DATA_CACHE_LOCK:
        if not _can_publish(key, expected_generation):
            return value
    started = time.perf_counter()
    size = _value_size(value)
    record_stage("cache.size", (time.perf_counter() - started) * 1000, size_bytes=size)
    with DATA_CACHE_LOCK:
        if not _can_publish(key, expected_generation):
            return value
        now = time.monotonic()
        expired = [cache_key for cache_key, entry in DATA_CACHE.items() if entry["expiresAt"] <= now]
        for cache_key in expired:
            DATA_CACHE.pop(cache_key, None)
        DATA_CACHE.pop(key, None)
        if size > min(CACHE_MAX_ITEM_BYTES, CACHE_MAX_BYTES):
            return value
        cached_bytes = sum(entry["sizeBytes"] for entry in DATA_CACHE.values())
        while DATA_CACHE and (len(DATA_CACHE) >= CACHE_MAX_ENTRIES or cached_bytes + size > CACHE_MAX_BYTES):
            oldest_key = min(DATA_CACHE, key=lambda cache_key: DATA_CACHE[cache_key]["expiresAt"])
            cached_bytes -= DATA_CACHE.pop(oldest_key)["sizeBytes"]
            record_cache("eviction")
        DATA_CACHE[key] = {
            "value": value,
            "expiresAt": now + ttl_seconds,
            "sizeBytes": size,
        }
    return value


def _can_publish(key, generation):
    """Called under DATA_CACHE_LOCK; bounded history keeps old readers conservative.

    Writers already enumerate the affected exact keys/prefixes for committed
    entries. Apply that same dependency set to fills, including absent entries.
    Unrelated writes no longer discard an otherwise current projection.
    """
    if generation is None or generation == _GENERATION:
        return True
    if generation < 0 or generation > _GENERATION:
        return False
    if not _INVALIDATIONS or generation < _INVALIDATIONS[0][0] - 1:
        return False
    return not any(
        sequence > generation and (key in keys or any(key.startswith(prefix) for prefix in prefixes))
        for sequence, keys, prefixes in _INVALIDATIONS
    )


def _value_size(value):
    """Bound container/string memory without serializing a second large JSON copy."""
    total, pending, seen = 0, [value], set()
    while pending:
        item = pending.pop()
        identity = id(item)
        if identity in seen:
            continue
        seen.add(identity)
        total += sys.getsizeof(item)
        if total > CACHE_MAX_ITEM_BYTES:
            break
        if isinstance(item, dict):
            pending.extend(item.keys())
            pending.extend(item.values())
        elif isinstance(item, _SEQUENCE_TYPES):
            pending.extend(item)
    return total


def invalidate_data_cache(*keys):
    global _GENERATION
    if not keys:
        return
    with DATA_CACHE_LOCK:
        _GENERATION += 1
        _INVALIDATIONS.append((_GENERATION, tuple(keys), ()))
        for key in keys:
            DATA_CACHE.pop(key, None)


def invalidate_data_cache_prefixes(*prefixes):
    global _GENERATION
    if not prefixes:
        return
    with DATA_CACHE_LOCK:
        _GENERATION += 1
        _INVALIDATIONS.append((_GENERATION, (), tuple(prefixes)))
        for key in list(DATA_CACHE.keys()):
            if any(key.startswith(prefix) for prefix in prefixes):
                DATA_CACHE.pop(key, None)


def log_perf(label, started_at, **fields):
    elapsed_ms = round((time.perf_counter() - started_at) * 1000, 1)
    emit_event("performance_operation", operation=label, durationMs=elapsed_ms, **fields)


def cache_key(prefix, **fields):
    encoded = json.dumps(fields, sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=_encode_set)
    return f"{prefix}::" + hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _encode_set(value):
    if isinstance(value, set | frozenset):
        return sorted(value, key=lambda item: json.dumps(item, sort_keys=True))
    raise TypeError(f"Unsupported cache key type: {type(value).__name__}")


def cache_performance_snapshot():
    with DATA_CACHE_LOCK:
        entries = len(DATA_CACHE)
    return performance_snapshot(cache_entries=entries, cache_capacity=CACHE_MAX_ENTRIES)
