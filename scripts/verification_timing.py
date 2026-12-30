"""Local duration estimates affect queue order and packing, never the set of tests."""

import json
import math
from pathlib import Path
from statistics import median

from release_runtime import atomic_json, require


def _valid(seconds):
    return type(seconds) in (int, float) and 0 < seconds <= 3600 and math.isfinite(seconds)


def _history(path):
    try:
        if path.resolve() != path.absolute() or not path.is_file() or path.stat().st_size > 8 * 1024**2:
            return {}
        payload = json.loads(path.read_text())
        if not isinstance(payload, dict) or payload.get("schema") != 1:
            return {}
        return {
            key: values[-5:]
            for key, values in payload["seconds"].items()
            if isinstance(values, list) and values and all(map(_valid, values))
        }
    except (OSError, KeyError, ValueError, AttributeError, RecursionError, RuntimeError):
        return {}


def load_timings(path):
    return {key: median(samples) for key, samples in _history(Path(path)).items()}


def save_timings(path, measurements):
    """Called under the host lock, from verified successful executions only."""
    path = Path(path)
    try:
        if path.resolve() != path.absolute():
            return
        history = _history(path)
        for key, value in measurements.items():
            if isinstance(key, str) and _valid(value):
                history[key] = [*history.get(key, [])[-4:], value]
        if history:
            atomic_json(path, {"schema": 1, "seconds": history})
    except (OSError, RuntimeError):
        pass  # A missing timing hint never invalidates verified evidence.


def estimates(items, weights):
    """Use the median of measured peers when the queue contains new tests."""
    values = {item: weights[item] for item in items if _valid(weights.get(item))}
    fallback = median(values.values()) if values else 1
    return {item: values.get(item, fallback) for item in items}


def ordered(items, weights):
    items = list(items)
    costs = estimates(items, weights)
    return sorted(items, key=costs.get, reverse=True)


def balanced_shards(items, count, weights, *, sizes=None, limit=None, seconds_limit=None):
    """Longest processing time first, never splitting an indivisible test file."""
    require(count > 0, "Invalid shard count")
    items = list(items)
    costs = estimates(items, weights)
    sizes = sizes or {}
    shards = [[] for _ in range(min(count, len(items)))]
    loads = [0] * len(shards)
    lengths = [0] * len(shards)
    for item in sorted(items, key=costs.get, reverse=True):
        size = sizes.get(item, 1)
        candidates = (
            i
            for i, n in enumerate(lengths)
            if not n
            or (limit is None or n + size <= limit)
            and (seconds_limit is None or loads[i] + costs[item] <= seconds_limit)
        )
        index = min(candidates, key=loads.__getitem__, default=len(shards))
        if index == len(shards):
            shards.append([])
            loads.append(0)
            lengths.append(0)
        shards[index].append(item)
        loads[index] += costs[item]
        lengths[index] += size
    return shards
