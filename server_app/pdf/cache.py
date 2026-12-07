"""Disk-backed PDF artifacts and background export jobs."""

from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import time
import uuid
from collections.abc import Callable
from itertools import count
from pathlib import Path
from queue import PriorityQueue
from threading import Lock, Thread
from typing import BinaryIO

from server_app.config import PDF_CACHE_MAX_BYTES, PDF_CACHE_PATH, PDF_CACHE_TTL_SECONDS, PDF_EXPORT_MAX_PENDING
from server_app.pdf.cache_work import ArtifactWork, PdfExportJob, PendingArtifacts, ScheduledTask, SourcedPdf
from server_app.performance import record_stage
from server_app.runtime_logging import bind_log_context, emit_event

PDF_JOB_TTL_SECONDS = 24 * 60 * 60
PDF_CACHE_PRUNE_INTERVAL_SECONDS = 60
PDF_PRIORITY_USER = 0
PDF_PRIORITY_WARM = 10
PDF_LATENCY_SAMPLE_LIMIT = 256
PDF_MAX_RETAINED_JOBS = 512


class PdfQueueFull(RuntimeError):
    def __init__(self):
        super().__init__("PDF 导出队列繁忙，请稍后重试")


class PdfExportCache:
    """Serialize Chromium work while retaining finished artifacts on disk."""

    def __init__(
        self,
        root: Path = PDF_CACHE_PATH,
        *,
        max_bytes: int = PDF_CACHE_MAX_BYTES,
        artifact_ttl_seconds: int = PDF_CACHE_TTL_SECONDS,
        max_pending: int = PDF_EXPORT_MAX_PENDING,
    ):
        self.root = root
        self.max_bytes = max(int(max_bytes), 0)
        self.artifact_ttl_seconds = max(int(artifact_ttl_seconds), 0)
        self.max_pending = max(int(max_pending), 1)
        self._jobs: dict[str, PdfExportJob] = {}
        self._active_keys: dict[str, str] = {}
        self._versions: dict[str, int] = {}
        self._generation = 0
        self._key_locks: dict[str, tuple[Lock, int]] = {}
        self._lock = Lock()
        self._tasks: PriorityQueue[ScheduledTask] = PriorityQueue(maxsize=self.max_pending)
        self._pending_artifacts = PendingArtifacts()
        self._task_sequence = count()
        self._worker: Thread | None = None
        self._last_prune_at = 0.0
        self._maintenance_lock = Lock()
        self._publication_lock = Lock()
        self._accept_existing_artifacts = True
        self._published_artifacts: set[Path] = set()
        self._artifact_revision = 0
        self._artifact_summary = {"entries": 0, "sizeBytes": 0}
        self._artifact_summary_ready = False
        self._metrics = {
            "hits": 0,
            "misses": 0,
            "evictions": 0,
            "completed": 0,
            "failures": 0,
        }
        self._latency_samples: list[float] = []

    def invalidate(self, keys: list[str], *, document_prefixes: tuple[str, ...] = ()):
        with self._lock:
            affected = set(keys)
            if document_prefixes:
                variants = self._key_locks.keys() | {job.key for job in self._jobs.values()}
                affected.update(key for key in variants if key.startswith(document_prefixes))
            for key in affected:
                if self._has_inflight_locked(key):
                    self._versions[key] = self._versions.get(key, 0) + 1
                else:
                    self._versions.pop(key, None)
                self._unlink_artifact_locked(self.artifact_path(key))
                self._active_keys.pop(key, None)
            self._retire_ready_locked(affected)

    def invalidate_all(self):
        # Maintenance and publication always take these locks in this order.
        # Readers can see retired jobs immediately while slow disk cleanup runs.
        with self._maintenance_lock, self._publication_lock:
            with self._lock:
                self._generation += 1
                self._versions.clear()
                self._active_keys.clear()
                self._retire_ready_locked()
                self._accept_existing_artifacts = False
                self._published_artifacts.clear()
                self._artifact_revision += 1
                self._artifact_summary = {"entries": 0, "sizeBytes": 0}
                self._artifact_summary_ready = True
            artifacts = self.root / "artifacts"
            if artifacts.exists():
                for pattern in ("*.pdf", "*.source"):
                    for path in artifacts.glob(pattern):
                        path.unlink(missing_ok=True)

    def enqueue_artifact(
        self,
        *,
        owner_id: str,
        key: str,
        filename: str,
        content_type: str,
        render: Callable[[], bytes | SourcedPdf],
        priority: int = PDF_PRIORITY_USER,
        warm_scope: str | None = None,
    ) -> PdfExportJob:
        cached = self.artifact_path(key)
        self._prune_artifacts()
        with self._lock:
            self._cleanup_jobs_locked(reserve=1)
            if self._artifact_is_current_locked(cached) and cached.exists():
                self._metrics["hits"] += 1
                return self._ready_job(owner_id, key, filename, content_type, cached)
            self._metrics["misses"] += 1
            active_id = self._active_keys.get(key)
            if active_id and active_id in self._jobs:
                self._jobs[active_id].owner_ids.add(owner_id)
                return self._jobs[active_id]
            version = (self._generation, self._versions.get(key, 0))
            work = ArtifactWork(key, version, render, warm_scope if priority >= PDF_PRIORITY_WARM else None)
            replacement = self._pending_artifacts.coalesce(self._jobs, owner_id, work, filename, content_type)
            if replacement:
                job, old_key = replacement
                if self._active_keys.get(old_key) == job.id:
                    self._active_keys.pop(old_key)
                self._active_keys[key] = job.id
                self._prune_version_locked(old_key)
                return job
            self._admit_locked(priority)
            job = self._new_job(owner_id, key, filename, content_type, 1, priority=priority)
            self._pending_artifacts.add(job, work)
            self._active_keys[key] = job.id
        try:
            self._submit(priority, lambda: self._run_artifact(job.id))
        except Exception:
            self._fail(job.id, "PDF 后台任务暂时无法启动，请重试")
            with self._lock:
                pending = self._pending_artifacts.start(job.id)
                if self._active_keys.get(pending.key) == job.id:
                    self._active_keys.pop(pending.key, None)
                self._prune_version_locked(pending.key)
            raise
        return job

    def enqueue_batch(
        self,
        *,
        owner_id: str,
        filename: str,
        total: int,
        render: Callable[[Callable[[int], None]], bytes],
        priority: int = PDF_PRIORITY_USER,
    ) -> PdfExportJob:
        return self.enqueue_zip(
            owner_id=owner_id,
            filename=filename,
            total=total,
            write=lambda output, progress: output.write(render(progress)),
            priority=priority,
            failure_message="PDF 生成失败，请重试；如持续失败请联系管理员",
        )

    def enqueue_zip(
        self,
        *,
        owner_id: str,
        filename: str,
        total: int,
        write: Callable[[BinaryIO, Callable[[int], None]], None],
        priority: int = PDF_PRIORITY_USER,
        failure_message: str = "附件打包失败，请重试；如持续失败请联系管理员",
        cleanup: Callable[[], None] | None = None,
    ) -> PdfExportJob:
        with self._lock:
            self._cleanup_jobs_locked(reserve=1)
            self._admit_locked(priority)
            job = self._new_job(
                owner_id,
                f"batch:{uuid.uuid4().hex}",
                filename,
                "application/zip",
                total,
                priority=priority,
            )
        try:
            self._submit(priority, lambda: self._run_batch(job.id, write, failure_message, cleanup))
        except Exception:
            self._fail(job.id, "PDF 后台任务暂时无法启动，请重试")
            raise
        return job

    def render_cached(self, key: str, render: Callable[[], bytes | SourcedPdf]) -> bytes:
        key_lock = self._key_lock(key)
        try:
            with key_lock:
                path = self.artifact_path(key)
                cached = self._read_artifact(path)
                if cached is not None:
                    with self._lock:
                        self._metrics["hits"] += 1
                    return cached
                with self._lock:
                    self._metrics["misses"] += 1
                version = self._version_for(key)
                started_at = time.perf_counter()
                try:
                    body = render()
                except Exception as exc:
                    emit_event("pdf_cache_render_failed", level=logging.WARNING, error=exc, rate_limit=True)
                    self._record_render(time.perf_counter() - started_at, failed=True)
                    raise
                self._record_render(time.perf_counter() - started_at)
                self._publish_artifact(key, version, path, body)
                return body.body if isinstance(body, SourcedPdf) else body
        finally:
            self._release_key_lock(key, key_lock)

    def read_matching_artifact(self, key: str, source_digest: str) -> bytes | None:
        self._prune_artifacts()
        body = self._read_artifact(self.artifact_path(key), source_digest=source_digest)
        with self._lock:
            self._metrics["misses" if body is None else "hits"] += 1
        return body

    def snapshot(self):
        self._prune_artifacts()
        with self._lock:
            self._cleanup_jobs_locked()
            jobs = list(self._jobs.values())
            counters = dict(self._metrics)
            samples = list(self._latency_samples)
        artifacts = self._artifact_stats()
        lookups = counters["hits"] + counters["misses"]
        return {
            "cache": {
                **artifacts,
                "capacityBytes": self.max_bytes,
                "ttlSeconds": self.artifact_ttl_seconds,
                "hits": counters["hits"],
                "misses": counters["misses"],
                "evictions": counters["evictions"],
                "hitRate": round(counters["hits"] / lookups, 4) if lookups else None,
            },
            "jobs": {
                "queued": sum(job.status == "queued" for job in jobs),
                "rendering": sum(job.status == "rendering" for job in jobs),
                "ready": sum(job.status == "ready" for job in jobs),
                "failed": sum(job.status == "failed" for job in jobs),
                "active": sum(job.status in {"queued", "rendering"} for job in jobs),
                "backgroundQueued": sum(job.status == "queued" and job.priority >= PDF_PRIORITY_WARM for job in jobs),
            },
            "renders": {
                "completed": counters["completed"],
                "failures": counters["failures"],
                **_latency_summary(samples),
            },
        }

    def get_job(self, job_id: str, user: dict) -> PdfExportJob:
        with self._lock:
            self._cleanup_jobs_locked()
            job = self._jobs.get(job_id)
            if not job:
                raise LookupError("PDF 导出任务已过期，请重新导出")
            if user.get("role") != "admin" and user.get("id") not in job.owner_ids:
                raise PermissionError("无权访问该 PDF 导出任务")
            if job.status == "ready" and (not job.path or not job.path.is_file()):
                job.status = "failed"
                job.error = "PDF 缓存已失效，请重新导出"
            return job

    def read_job(self, job: PdfExportJob) -> bytes:
        with self.open_job(job) as stream:
            return stream.read()

    def open_job(self, job: PdfExportJob) -> BinaryIO:
        with self._lock:
            if job.status == "failed":
                raise ValueError(job.error or "PDF 生成失败，请重新导出")
            if job.status != "ready" or not job.path:
                raise ValueError("PDF 文件仍在生成中")
            try:
                return job.path.open("rb")
            except FileNotFoundError as exc:
                raise ValueError("PDF 缓存已失效，请重新导出") from exc

    def job_payload(self, job: PdfExportJob) -> dict:
        return {
            "id": job.id,
            "status": job.status,
            "completed": job.completed,
            "total": job.total,
            "filename": job.filename,
            "error": job.error,
            "downloadUrl": f"/api/pdf-export-jobs/{job.id}/download" if job.status == "ready" else "",
        }

    def artifact_path(self, key: str) -> Path:
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.root / "artifacts" / f"{digest}.pdf"

    def _run_artifact(self, job_id: str):
        with self._lock:
            work = self._pending_artifacts.start(job_id)
            key, version, render = work.key, work.version, work.render
            current = version == (self._generation, self._versions.get(key, 0))
            if current:
                self._jobs[job_id].status = "rendering"
                self._jobs[job_id].updated_at = time.time()
        started_at = time.perf_counter()
        try:
            if not current:
                self._fail(job_id, "源数据已更新，请重新导出 PDF")
                return
            artifact = render()
            path = self.artifact_path(key)
            if self._publish_artifact(key, version, path, artifact):
                self._complete(job_id, path, 1, version=version)
                emit_event("pdf_export_completed", jobId=job_id, count=1)
                self._record_render(time.perf_counter() - started_at)
            else:
                self._fail(job_id, "源数据已更新，正在刷新 PDF")
                self._record_render(time.perf_counter() - started_at, failed=True)
        except Exception as exc:
            emit_event("pdf_export_failed", level=logging.WARNING, error=exc, rate_limit=True, jobId=job_id)
            self._fail(job_id, "PDF 生成失败，请重试；如持续失败请联系管理员")
            self._record_render(time.perf_counter() - started_at, failed=True)
        finally:
            with self._lock:
                if self._active_keys.get(key) == job_id:
                    self._active_keys.pop(key, None)
                self._prune_version_locked(key)

    def _run_batch(self, job_id: str, write, failure_message, cleanup):
        self._set_status(job_id, "rendering")
        started_at = time.perf_counter()
        try:
            path = self.root / "jobs" / f"{job_id}.zip"
            temporary = self._stage_file(
                path, lambda output: write(output, lambda done: self._set_completed(job_id, done))
            )
            try:
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)
            job = self._jobs[job_id]
            self._complete(job_id, path, job.total)
            emit_event("pdf_batch_export_completed", jobId=job_id, count=job.total)
            self._record_render(time.perf_counter() - started_at)
        except Exception as exc:
            emit_event("pdf_batch_export_failed", level=logging.WARNING, error=exc, rate_limit=True, jobId=job_id)
            self._fail(job_id, failure_message)
            self._record_render(time.perf_counter() - started_at, failed=True)
        finally:
            if cleanup is not None:
                cleanup()

    def _admit_locked(self, priority):
        active = sum(job.status in {"queued", "rendering"} for job in self._jobs.values())
        limit = self.max_pending
        if priority >= PDF_PRIORITY_WARM:
            limit = max(1, limit - max(1, limit // 4))
        if active >= limit:
            raise PdfQueueFull()

    def _new_job(
        self,
        owner_id: str,
        key: str,
        filename: str,
        content_type: str,
        total: int,
        *,
        priority: int = PDF_PRIORITY_USER,
    ) -> PdfExportJob:
        job = PdfExportJob(
            id=uuid.uuid4().hex,
            owner_id=owner_id,
            key=key,
            filename=filename,
            content_type=content_type,
            total=max(total, 1),
            updated_at=time.time(),
            priority=priority,
        )
        self._jobs[job.id] = job
        job.owner_ids.add(owner_id)
        return job

    def _ready_job(self, owner_id: str, key: str, filename: str, content_type: str, path: Path) -> PdfExportJob:
        job = self._new_job(owner_id, key, filename, content_type, 1)
        job.status = "ready"
        job.completed = 1
        job.path = path
        return job

    def _set_status(self, job_id: str, status: str):
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job.status = status
                job.updated_at = time.time()

    def _set_completed(self, job_id: str, completed: int):
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job.completed = min(completed, job.total)
                job.updated_at = time.time()

    def _complete(self, job_id: str, path: Path, completed: int, *, version=None):
        with self._lock:
            job = self._jobs.get(job_id)
            if job and version is not None and (self._generation, self._versions.get(job.key, 0)) != version:
                job.status = "failed"
                job.error = "源数据已更新，请重新导出 PDF"
                return
            if job:
                job.status = "ready"
                job.completed = completed
                job.path = path
                job.updated_at = time.time()

    def _fail(self, job_id: str, message: str):
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job.status = "failed"
                job.error = message or "PDF 生成失败"
                job.updated_at = time.time()

    def _version_for(self, key: str) -> tuple[int, int]:
        with self._lock:
            return self._generation, self._versions.get(key, 0)

    def _read_artifact(self, path, *, source_digest=None):
        # Open while protected, then read the stable file descriptor outside the
        # lock. An invalidation may unlink the name without breaking this reader.
        with self._lock:
            if not self._artifact_is_current_locked(path):
                return None
            if source_digest is not None:
                try:
                    source, _, body_digest = path.with_suffix(".source").read_text(encoding="ascii").partition("\n")
                except (OSError, UnicodeError):
                    return None
                if source != source_digest:
                    return None
            try:
                stream = path.open("rb")
            except FileNotFoundError:
                return None
        with stream:
            body = stream.read()
        if source_digest is not None and hashlib.sha256(body).hexdigest() != body_digest:
            return None
        return body

    def _artifact_is_current_locked(self, path):
        # After a full invalidation, leftover files from a failed disk cleanup
        # cannot be accepted until this process publishes the current generation.
        return self._accept_existing_artifacts or path in self._published_artifacts

    def _publish_artifact(self, key, version, path, artifact):
        body = artifact.body if isinstance(artifact, SourcedPdf) else artifact
        temporary = self._stage(path, body)
        source_path = path.with_suffix(".source")
        temporary_source = None
        try:
            if isinstance(artifact, SourcedPdf):
                record = f"{artifact.source_digest}\n{hashlib.sha256(body).hexdigest()}"
                temporary_source = self._stage(source_path, record.encode("ascii"))
            # Only atomic publication is serialized with invalidation; writing
            # potentially large temporary files never holds the metadata lock.
            with self._publication_lock, self._lock:
                if (self._generation, self._versions.get(key, 0)) != version:
                    return False
                try:
                    old_size = path.stat().st_size if self._artifact_is_current_locked(path) else None
                except FileNotFoundError:
                    old_size = None
                if temporary_source is None:
                    source_path.unlink(missing_ok=True)
                else:
                    os.replace(temporary_source, source_path)
                os.replace(temporary, path)
                self._published_artifacts.add(path)
                self._artifact_revision += 1
                if self._artifact_summary_ready:
                    self._artifact_summary["entries"] += int(old_size is None)
                    self._artifact_summary["sizeBytes"] += len(body) - (old_size or 0)
                return True
        finally:
            temporary.unlink(missing_ok=True)
            if temporary_source is not None:
                temporary_source.unlink(missing_ok=True)

    def _stage(self, path: Path, body: bytes):
        return self._stage_file(path, lambda stream: stream.write(body))

    def _stage_file(self, path: Path, write):
        path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
        temporary = Path(temporary_name)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                write(stream)
            return temporary
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise

    def _retire_ready_locked(self, keys=None):
        for job in self._jobs.values():
            if (
                job.status == "ready"
                and job.path
                and job.path.parent == self.root / "artifacts"
                and (keys is None or job.key in keys)
            ):
                job.status = "failed"
                job.error = "源数据已更新，请重新导出 PDF"
                job.updated_at = time.time()

    def _has_inflight_locked(self, key):
        return key in self._key_locks or any(
            job.key == key and job.status in {"queued", "rendering"} for job in self._jobs.values()
        )

    def _prune_version_locked(self, key):
        if not self._has_inflight_locked(key):
            self._versions.pop(key, None)

    def _cleanup_jobs_locked(self, *, reserve=0):
        cutoff = time.time() - PDF_JOB_TTL_SECONDS
        finished = sorted(
            (job for job in self._jobs.values() if job.status in {"ready", "failed"}), key=lambda job: job.updated_at
        )
        excess = max(len(self._jobs) + reserve - PDF_MAX_RETAINED_JOBS, 0)
        stale = list(
            dict.fromkeys(
                [job.id for job in finished[:excess]]
                + [
                    job_id
                    for job_id, job in self._jobs.items()
                    if job.updated_at < cutoff and job.status in {"ready", "failed"}
                ]
            )
        )
        for job_id in stale:
            job = self._jobs.pop(job_id)
            if job.path and job.path.parent == self.root / "jobs":
                job.path.unlink(missing_ok=True)

    def _submit(self, priority: int, callback: Callable[[], None]):
        with self._lock:
            if not self._worker or not self._worker.is_alive():
                self._worker = Thread(target=self._work, name="cageledger-pdf-export", daemon=True)
                self._worker.start()
            sequence = next(self._task_sequence)
        self._tasks.put(ScheduledTask(priority, sequence, bind_log_context(callback)))

    def _work(self):
        while True:
            task = self._tasks.get()
            try:
                task.callback()
            except Exception:
                # bind_log_context recorded the safe exception context already.
                emit_event("pdf_worker_recovered", level=logging.WARNING, rate_limit=True)
            finally:
                self._tasks.task_done()

    def _key_lock(self, key: str) -> Lock:
        with self._lock:
            entry = self._key_locks.get(key)
            if entry:
                key_lock, users = entry
                self._key_locks[key] = (key_lock, users + 1)
                return key_lock
            key_lock = Lock()
            self._key_locks[key] = (key_lock, 1)
            return key_lock

    def _release_key_lock(self, key: str, key_lock: Lock):
        with self._lock:
            entry = self._key_locks.get(key)
            if not entry or entry[0] is not key_lock:
                return
            if entry[1] == 1:
                self._key_locks.pop(key, None)
                self._prune_version_locked(key)
            else:
                self._key_locks[key] = (key_lock, entry[1] - 1)

    def _record_render(self, elapsed_seconds: float, *, failed=False):
        with self._lock:
            self._metrics["failures" if failed else "completed"] += 1
            self._latency_samples.append(max(elapsed_seconds * 1000, 0))
            if len(self._latency_samples) > PDF_LATENCY_SAMPLE_LIMIT:
                del self._latency_samples[:-PDF_LATENCY_SAMPLE_LIMIT]

    def _unlink_artifact_locked(self, path):
        path.with_suffix(".source").unlink(missing_ok=True)
        try:
            size = path.stat().st_size
        except FileNotFoundError:
            self._published_artifacts.discard(path)
            return False
        path.unlink(missing_ok=True)
        self._published_artifacts.discard(path)
        self._artifact_revision += 1
        if self._artifact_summary_ready:
            self._artifact_summary["entries"] = max(self._artifact_summary["entries"] - 1, 0)
            self._artifact_summary["sizeBytes"] = max(self._artifact_summary["sizeBytes"] - size, 0)
        return True

    def _prune_artifacts(self, *, force=False):
        # Directory enumeration/stat/sorting never owns the job metadata lock.
        # A concurrent submit/snapshot uses the last bounded statistics snapshot.
        if not self._maintenance_lock.acquire(blocking=False):
            return
        started = time.perf_counter()
        try:
            with self._lock:
                now_monotonic = time.monotonic()
                if not force and now_monotonic - self._last_prune_at < PDF_CACHE_PRUNE_INTERVAL_SECONDS:
                    return
                self._last_prune_at = now_monotonic
                revision = self._artifact_revision
            now = time.time()
            files = []
            for path in (self.root / "artifacts").glob("*.pdf"):
                try:
                    stat = path.stat()
                except OSError:
                    continue
                files.append((stat.st_mtime, path, stat))
            total_bytes = sum(stat.st_size for _, _, stat in files)
            remaining, removed = len(files), 0
            for mtime, path, observed in sorted(files):
                with self._lock:
                    expired = not self._artifact_is_current_locked(path) or (
                        self.artifact_ttl_seconds and now - mtime > self.artifact_ttl_seconds
                    )
                    if not expired and (not self.max_bytes or total_bytes <= self.max_bytes):
                        continue
                    try:
                        current = path.stat()
                    except OSError:
                        continue
                    # A new atomic publication at this name must survive a stale scan.
                    if current != observed:
                        continue
                    if self._unlink_artifact_locked(path):
                        self._metrics["evictions"] += 1
                        removed += 1
                        remaining -= 1
                        total_bytes -= observed.st_size
            with self._lock:
                if self._artifact_revision == revision + removed:
                    self._artifact_summary = {"entries": remaining, "sizeBytes": total_bytes}
                    self._artifact_summary_ready = True
                else:
                    # Incremental updates remain authoritative; reconcile an initial
                    # or externally changed directory on the next maintenance pass.
                    self._last_prune_at = 0
        finally:
            self._maintenance_lock.release()
            record_stage("pdf.maintenance", (time.perf_counter() - started) * 1000)

    def _artifact_stats(self):
        with self._lock:
            return dict(self._artifact_summary)


def _latency_summary(samples):
    if not samples:
        return {
            "sampleCount": 0,
            "averageMs": None,
            "p50Ms": None,
            "p95Ms": None,
            "maxMs": None,
        }
    ordered = sorted(samples)
    return {
        "sampleCount": len(ordered),
        "averageMs": round(sum(ordered) / len(ordered), 1),
        "p50Ms": round(ordered[(len(ordered) - 1) // 2], 1),
        "p95Ms": round(ordered[max((len(ordered) * 95 + 99) // 100 - 1, 0)], 1),
        "maxMs": round(ordered[-1], 1),
    }


pdf_export_cache = PdfExportCache()
