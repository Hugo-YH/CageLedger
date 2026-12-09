"""Compare inspection-finding reads and writes on disposable SQLite copies.

Run with node scripts/run_python.mjs scripts/benchmark_inspection_findings.py.
The baseline uses the original sort expression and existing indexes. Both sides
run the real list service on copies of the same synthetic rows.
"""

import argparse
import hashlib
import json
import math
import os
import shutil
import sqlite3
import statistics
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import partial
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server_app.persistence.indexes import FINDING_DEFAULT_ORDER_INDEX, INDEX_STATEMENTS  # noqa: E402
from server_app.persistence.inspection_schema import finding_list_order, initialize_inspection_schema  # noqa: E402

ADMIN = {"id": "admin", "role": "admin"}
FINDINGS_PER_INSPECTION = 10
INSERT_FINDING = """INSERT INTO animal_inspection_findings
    (id, inspection_id, room_id, module_code, node_code, severity, status, recheck_due_at, updated_at, payload)
    VALUES (?, ?, ?, 'synthetic-module', ?, 1, ?, ?, ?, '{}')"""


def percentiles(samples):
    ordered = sorted(samples)
    return {
        "p50Ms": round(statistics.median(ordered), 4),
        "p95Ms": round(ordered[math.ceil(len(ordered) * 0.95) - 1], 4),
    }


def open_database(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def seed(conn, findings):
    initialize_inspection_schema(conn)
    for statement in INDEX_STATEMENTS:
        if " ON animal_" in statement and FINDING_DEFAULT_ORDER_INDEX not in statement:
            conn.execute(statement)
    inspection_count = math.ceil(findings / FINDINGS_PER_INSPECTION)
    parents = []
    for index in range(inspection_count):
        rare = index >= max(inspection_count - 3, 1)
        room = "rare-room" if rare else f"room-{index % 100:02}"
        creator = "rare-actor" if rare else f"actor-{index % 10}"
        updated = f"2026-10-{index % 27 + 1:02}T{index % 24:02}:00:00"
        parents.append((f"inspection-{index:05}", room, room, creator, creator, updated))
    with conn:
        conn.execute(
            "INSERT INTO inspection_catalog_versions VALUES ('v', 'synthetic', 'published', '2026-01-01', '{}')"
        )
        conn.executemany(
            "INSERT INTO animal_inspections VALUES (?, ?, ?, '', '[]', 'submitted', 'v', ?, ?, NULL, ?, '{}', '{}')",
            parents,
        )
        statuses = ("pending", "in_progress", "resolved", "resolved")
        for start in range(0, findings, 5_000):
            rows = []
            for index in range(start, min(start + 5_000, findings)):
                parent, node = divmod(index, FINDINGS_PER_INSPECTION)
                inspection_id, room, _, _, _, updated = parents[parent]
                status = statuses[(parent + node) % len(statuses)]
                if room == "rare-room" and node == 0:
                    status = "pending_recheck"
                due = f"2026-11-{parent % 13 + 1:02}" if node % 3 else None
                rows.append((f"finding-{index:06}", inspection_id, room, f"node-{node}", status, due, updated))
            conn.executemany(INSERT_FINDING, rows)
    return parents


def legacy_order(prefix, *, indexed):
    return finding_list_order(prefix)


def read_baseline(service, conn, actor, filters):
    with patch.object(service, "finding_list_order", new=legacy_order):
        return service.list_findings(conn, actor, filters)


def read_sql(conn, operation):
    statements = []
    conn.set_trace_callback(statements.append)
    try:
        response = operation()
    finally:
        conn.set_trace_callback(None)
    page = next(sql for sql in statements if "FROM animal_inspection_findings f" in sql and "ORDER BY" in sql)
    count = next(sql for sql in statements if sql.startswith("SELECT COUNT(*) FROM animal_inspection_findings f"))
    return response, {"pageSelect": page, "countSelect": count}


def measure_case(connections, reads, repeats, *, indexed):
    before, after = connections
    original, updated = reads
    expected, legacy_sql = read_sql(before, original)
    actual, indexed_sql = read_sql(after, updated)
    if actual != expected or legacy_sql["countSelect"] != indexed_sql["countSelect"]:
        raise AssertionError("Inspection findings response or exact count query changed")
    result = {
        "equivalent": True,
        "rows": len(expected["items"]),
        "exactTotal": expected["page"]["total"],
        "responseSha256": hashlib.sha256(json.dumps(expected, sort_keys=True).encode()).hexdigest(),
    }
    samples = {}
    operations = []
    for label, conn, read, queries in zip(
        ("baseline", "indexed"), connections, reads, (legacy_sql, indexed_sql), strict=True
    ):
        sample = {"listService": [], "pageSelect": [], "countSelect": []}
        samples[label] = sample
        operations.append((conn, read, queries, sample))
        plans = {name: [row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + sql)] for name, sql in queries.items()}
        using_order_index = any(FINDING_DEFAULT_ORDER_INDEX in step for step in plans["pageSelect"])
        if using_order_index != (label == "indexed" and indexed):
            raise AssertionError(f"Unexpected {label} plan: {plans}")
        result[label] = {"plans": plans}
    for iteration in range(repeats):
        for conn, read, queries, sample in operations if iteration % 2 == 0 else reversed(operations):
            started = time.perf_counter()
            response = read()
            sample["listService"].append((time.perf_counter() - started) * 1_000)
            if response != expected:
                raise AssertionError("Repeated inspection findings response changed")
            for name, sql in queries.items():
                started = time.perf_counter()
                conn.execute(sql).fetchall()
                sample[name].append((time.perf_counter() - started) * 1_000)
    for label, sample in samples.items():
        result[label].update({name: percentiles(values) for name, values in sample.items()})
    return result


def database_size(conn, path):
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    try:
        index_bytes = conn.execute(
            "SELECT coalesce(sum(pgsize), 0) FROM dbstat WHERE name=?", (FINDING_DEFAULT_ORDER_INDEX,)
        ).fetchone()[0]
    except sqlite3.OperationalError:
        index_bytes = None  # dbstat is optional in SQLite builds.
    return {"databaseBytes": path.stat().st_size, "orderIndexBytes": index_bytes}


def measure_fresh_connections(service, paths, repeats, expected_sha256):
    # Reopen SQLite to reset its connection cache. The OS page cache stays warm.
    samples = {"baseline": [], "indexed": []}
    sides = list(zip(samples, paths, (partial(read_baseline, service), service.list_findings), strict=True))
    for iteration in range(repeats):
        for label, path, read in sides if iteration % 2 == 0 else reversed(sides):
            with closing(open_database(path)) as conn:
                started = time.perf_counter()
                response = read(conn, ADMIN, {"view": "summary", "limit": 20})
                samples[label].append((time.perf_counter() - started) * 1_000)
                if hashlib.sha256(json.dumps(response, sort_keys=True).encode()).hexdigest() != expected_sha256:
                    raise AssertionError("A fresh connection returned a different default page")
    return {label: percentiles(values) for label, values in samples.items()}


def measure_batch_writes(connections, parents, size, repeats):
    samples = {label: {"insertCommit": [], "updateCommit": []} for label in ("baseline", "indexed")}
    for cycle in range(repeats):
        inserted = []
        updates = []
        for row in range(size):
            parent, room, *_ = parents[row % len(parents)]
            inserted.append((f"new-{cycle}-{row}", parent, room, f"extra-{cycle}-{row}", "pending", None, "2026-12-01"))
            status = "resolved" if cycle % 2 else "in_progress"
            updates.append(
                (status, f"2026-11-{cycle % 27 + 1:02}", f"2026-12-{cycle % 27 + 1:02}", f"finding-{row:06}")
            )
        operations = (
            ("insertCommit", INSERT_FINDING, inserted),
            (
                "updateCommit",
                "UPDATE animal_inspection_findings SET status=?, recheck_due_at=?, updated_at=? WHERE id=?",
                updates,
            ),
        )
        sides = list(zip(samples, connections, strict=True))
        for operation, sql, rows in operations:
            for label, conn in sides if cycle % 2 == 0 else reversed(sides):
                started = time.perf_counter()
                with conn:
                    cursor = conn.executemany(sql, rows)
                samples[label][operation].append((time.perf_counter() - started) * 1_000)
                if cursor.rowcount != size:
                    raise AssertionError("Batch did not write every row")
    return {
        "rowsPerBatch": size,
        **{
            label: {name: percentiles(values) for name, values in metrics.items()} for label, metrics in samples.items()
        },
    }


def measure_concurrent(service, path, expected_total, batch_rows, rounds):
    ready = Barrier(4, timeout=30)
    wal_path = path.with_name(path.name + "-wal")
    with closing(open_database(path)) as conn:
        if conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
            raise AssertionError("Could not reset WAL before concurrent measurement")

    def read_pages():
        samples = []
        with closing(open_database(path)) as conn:
            for _ in range(rounds):
                ready.wait()
                started = time.perf_counter()
                response = service.list_findings(conn, ADMIN, {"view": "summary", "limit": 20})
                samples.append((time.perf_counter() - started) * 1_000)
                if response["page"]["total"] != expected_total or len(response["items"]) != min(20, expected_total):
                    raise AssertionError("Concurrent default page lost findings")
        return samples

    def write_batches(writer):
        commits, waits = [], []
        wal_bytes = 0
        ids = [f"finding-{row:06}" for row in range(writer * batch_rows, (writer + 1) * batch_rows)]
        with closing(open_database(path)) as conn:
            for cycle in range(rounds):
                status = "resolved" if cycle % 2 else "in_progress"
                due_at = f"2026-11-{cycle % 27 + 1:02}"
                updated_at = f"2026-12-{cycle % 27 + 1:02}"
                rows = [(status, due_at, updated_at, identity) for identity in ids]
                ready.wait()
                started = time.perf_counter()
                with conn:
                    conn.execute("BEGIN IMMEDIATE")
                    acquired = time.perf_counter()
                    cursor = conn.executemany(
                        "UPDATE animal_inspection_findings SET status=?, recheck_due_at=?, updated_at=? WHERE id=?",
                        rows,
                    )
                    if cursor.rowcount != batch_rows:
                        raise AssertionError("Concurrent batch did not update every row")
                commits.append((time.perf_counter() - started) * 1_000)
                waits.append((acquired - started) * 1_000)
                wal_bytes = max(wal_bytes, wal_path.stat().st_size)
        return commits, waits, wal_bytes

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=4) as workers:
        readers = [workers.submit(read_pages) for _ in range(2)]
        writers = [workers.submit(write_batches, writer) for writer in range(2)]
        reads = [sample for reader in readers for sample in reader.result()]
        write_results = [writer.result() for writer in writers]
    elapsed = time.perf_counter() - started
    commits = [sample for batch, _, _ in write_results for sample in batch]
    waits = [sample for _, wait, _ in write_results for sample in wait]
    digest = hashlib.sha256()
    with closing(open_database(path)) as conn:
        if (
            conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok"
            or conn.execute("PRAGMA foreign_key_check").fetchone()
        ):
            raise AssertionError("Concurrent run failed SQLite integrity checks")
        for row in conn.execute("SELECT * FROM animal_inspection_findings ORDER BY id"):
            digest.update((json.dumps(tuple(row)) + "\n").encode())
    return {
        "listService": percentiles(reads),
        "batchCommit": percentiles(commits),
        "acquireWriteLock": percentiles(waits),
        "holdWriteLockThroughCommit": percentiles([commit - wait for commit, wait in zip(commits, waits, strict=True)]),
        "maxWalBytesObservedAfterCommit": max(wal_bytes for _, _, wal_bytes in write_results),
        "listRequests": len(reads),
        "committedBatches": len(commits),
        "elapsedSeconds": round(elapsed, 4),
        "findingsSha256": digest.hexdigest(),
    }


def compare(service, directory, findings, repeats, batch_rows, concurrent_rounds):
    seed_path = directory / "seed.sqlite"
    with closing(open_database(seed_path)) as seed_conn:
        parents = seed(seed_conn, findings)
        seed_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    index_statement = next(sql for sql in INDEX_STATEMENTS if FINDING_DEFAULT_ORDER_INDEX in sql)
    results = {}
    for analyzed in (False, True):
        baseline_path = directory / f"baseline-{analyzed}.sqlite"
        indexed_path = directory / f"indexed-{analyzed}.sqlite"
        shutil.copyfile(seed_path, baseline_path)
        shutil.copyfile(seed_path, indexed_path)
        with closing(open_database(baseline_path)) as before, closing(open_database(indexed_path)) as after:
            started = time.perf_counter()
            with after:
                after.execute("BEGIN IMMEDIATE")
                after.execute(index_statement)
            construction = round((time.perf_counter() - started) * 1_000, 4)
            if analyzed:
                before.execute("ANALYZE")
                after.execute("ANALYZE")
            sizes = {"baseline": database_size(before, baseline_path), "indexed": database_size(after, indexed_path)}
            cases = (
                ("defaultPage", ADMIN, {}, True),
                ("deepPage", ADMIN, {"offset": findings // 5}, True),
                ("commonStatus", ADMIN, {"status": "pending"}, False),
                ("rareStatus", ADMIN, {"status": "pending_recheck"}, False),
                ("emptyStatus", ADMIN, {"status": "no-such-status"}, False),
                ("rareRoom", ADMIN, {"room": "rare-room"}, False),
                ("roomScope", {"id": "rare-actor", "role": "user", "roomIds": ["rare-room"]}, {}, False),
                ("noAccess", {"id": "absent", "role": "user", "roomIds": []}, {}, False),
            )
            reads = {}
            for name, actor, values, indexed in cases:
                filters = {"view": "summary", "limit": 20, **values}
                operations = (
                    partial(read_baseline, service, before, actor, filters),
                    partial(service.list_findings, after, actor, filters),
                )
                reads[name] = measure_case((before, after), operations, repeats, indexed=indexed)
            paths = (baseline_path, indexed_path)
            fresh = measure_fresh_connections(service, paths, repeats, reads["defaultPage"]["responseSha256"])
            writes = measure_batch_writes((before, after), parents, min(batch_rows, findings), repeats)
            result = {
                "buildIndexMs": construction,
                "sizesBeforeWriteBatches": sizes,
                "databaseGrowthBytes": sizes["indexed"]["databaseBytes"] - sizes["baseline"]["databaseBytes"],
                "reads": reads,
                "freshConnectionDefaultPage": fresh,
                "writes": writes,
                "walBytesAfterWriteBatches": {
                    label: (path.parent / (path.name + "-wal")).stat().st_size
                    for label, path in zip(("baseline", "indexed"), paths, strict=True)
                },
            }
            if concurrent_rounds and analyzed:
                size = min(batch_rows, findings // 2)
                total = reads["defaultPage"]["exactTotal"] + repeats * min(batch_rows, findings)
                with patch.object(service, "finding_list_order", new=legacy_order):
                    baseline = measure_concurrent(service, baseline_path, total, size, concurrent_rounds)
                indexed = measure_concurrent(service, indexed_path, total, size, concurrent_rounds)
                if baseline["findingsSha256"] != indexed["findingsSha256"]:
                    raise AssertionError("Concurrent runs produced different persisted findings")
                result["concurrentUpdates"] = {"rowsPerBatch": size, "baseline": baseline, "indexed": indexed}
            results["analyzed" if analyzed else "noStatistics"] = result
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--findings", nargs="+", type=int, default=[10_000, 100_000])
    parser.add_argument("--repeats", type=int, default=20)
    parser.add_argument("--write-batch", type=int, default=500)
    parser.add_argument(
        "--concurrent-rounds", type=int, default=0, help="Run two readers and two writers after ANALYZE"
    )
    args = parser.parse_args()
    if min(*args.findings, args.repeats, args.write_batch) < 1:
        parser.error("counts, repeats and batch size must be positive")
    if args.concurrent_rounds < 0 or (args.concurrent_rounds and min(args.findings) < 2):
        parser.error("concurrent rounds cannot be negative and require at least two findings")
    with tempfile.TemporaryDirectory(prefix="cageledger-inspection-benchmark-") as temporary:
        root = Path(temporary)
        os.environ.update(
            CAGELEDGER_DATA_ROOT=str(root),
            CAGELEDGER_DB=str(root / "unused.sqlite"),
            CAGELEDGER_LOG_PERSISTENCE_ENABLED="0",
            CAGELEDGER_PERFORMANCE_HISTORY_ENABLED="0",
        )
        from server_app.domains.animal_management import service

        result = {"sqliteVersion": sqlite3.sqlite_version, "repeats": args.repeats, "cases": {}}
        for findings in dict.fromkeys(args.findings):
            directory = root / str(findings)
            directory.mkdir()
            result["cases"][str(findings)] = compare(
                service, directory, findings, args.repeats, args.write_batch, args.concurrent_rounds
            )
        print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
