"""Bounded, account-owned original uploads; receipts live only for this server process."""

import hashlib
import re
import tempfile
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import copy_context
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from server_app.runtime_logging import log_stage

from .recognition_images import (
    MAX_IMAGE_BYTES,
    MAX_IMAGES,
    MAX_TOTAL_BYTES,
    RecognitionImage,
    decode_images,
    image_name,
    validate_image,
)

# The route admits at most two uploads. A single lazy helper overlaps
# hashing with JPEG/PNG/WebP decoding without adding extra decoder threads.
_CHECKSUMS = ThreadPoolExecutor(max_workers=1, thread_name_prefix="intake-hash")


class UploadExpired(ValueError):
    def __init__(self):
        super().__init__("预约图片暂存已过期，请重新上传")


class RecognitionBusy(ValueError):
    pass


@dataclass(frozen=True)
class Upload:
    owner: str
    name: str
    mime: str
    size: int
    sha256: str
    deadline: float
    expires_at: str
    path: Path


def _upload_stage(stage):
    return log_stage("intake_upload", stage, component="intake", slow_only=True)


def _validate_files(files):
    # Byte-identical originals can share decoding and hashing within a single
    # multipart request. Names, quota, files and receipts are still per input.
    images = []
    for name, body in files:
        previous = next((image for _, image in images if isinstance(body, bytes) and body == image.body), None)
        if previous is None:
            image = validate_image(name, body)
            images.append((image.name, image))
        else:
            images.append((image_name(name), previous))
    return images


def _checksum(body):
    with _upload_stage("hash"):
        return hashlib.sha256(body).hexdigest()


def _prepare_upload(files):
    if len(files) == 1:
        name, body = files[0]
        if type(body) is bytes and 1024**2 <= len(body) <= MAX_IMAGE_BYTES:
            # Keep timing associated with this request. Always finish both
            # checks before reserving quota, even if validation fails.
            digest = _CHECKSUMS.submit(copy_context().run, _checksum, body)
            try:
                with _upload_stage("validate"):
                    image = validate_image(name, body)
            finally:
                checksum = digest.result()
            return [(image.name, image)], [checksum]
    with _upload_stage("validate"):
        return _validate_files(files), None


class RecognitionUploads:
    def __init__(self, *, ttl=1800, max_bytes=128 * 1024**2, max_files=64, clock=time.monotonic):
        self.ttl, self.max_bytes, self.max_files, self.clock = ttl, max_bytes, max_files, clock
        self.records = {}
        self.saved = set()
        self.lock = threading.RLock()
        self._idle = threading.Condition(self.lock)
        self._pending = {}
        self._readers = Counter()
        self.directory = None

    def _prune(self, *, reclaim_saved=False):
        for identity, record in list(self.records.items()):
            if identity in self._readers:
                continue
            if record.deadline <= self.clock() or (reclaim_saved and identity in self.saved):
                record.path.unlink(missing_ok=True)
                del self.records[identity]
                self.saved.discard(identity)

    def close(self):
        with self._idle:
            self._idle.wait_for(lambda: not self._pending and not self._readers)
            self.records.clear()
            self.saved.clear()
            if self.directory is not None:
                self.directory.cleanup()
                self.directory = None

    @contextmanager
    def _locked(self):
        with _upload_stage("wait"):
            self.lock.acquire()
        try:
            yield
        finally:
            self.lock.release()

    def _reserve(self, token, owner, count, size):
        self._prune(reclaim_saved=True)
        usage = [(record.owner, 1, record.size) for record in self.records.values()]
        usage.extend(self._pending.values())
        if (
            sum(n for _, n, _ in usage) + count > self.max_files
            or sum(b for _, _, b in usage) + size > self.max_bytes
            or sum(n for user, n, _ in usage if user == owner) + count > 16
            or sum(b for user, _, b in usage if user == owner) + size > 60 * 1024**2
        ):
            raise RecognitionBusy("预约图片暂存空间繁忙，请稍后重试")
        if self.directory is None:
            self.directory = tempfile.TemporaryDirectory(prefix="cageledger-intake-uploads-")
        self._pending[token] = (owner, count, size)
        return Path(self.directory.name)

    def add(self, owner, files):
        if not owner or not 1 <= len(files) <= MAX_IMAGES:
            raise ValueError("一次须上传 1 至 4 张预约图片")
        size = sum(len(body) for _, body in files)
        if size > MAX_TOTAL_BYTES:
            raise ValueError("预约图片合计不能超过 15 MiB")
        images, hashes = _prepare_upload(files)
        token, staged, result = object(), {}, []
        with self._locked(), _upload_stage("reserve"):
            directory = self._reserve(token, owner, len(images), size)
        # Pending originals consume their full quota but never become visible
        # until the whole batch is closed. Other requests can resolve meanwhile.
        try:
            if hashes is None:
                with _upload_stage("hash"):
                    hashes = [image.sha256 for _, image in images]
            with _upload_stage("store"):
                for (name, image), checksum in zip(images, hashes, strict=True):
                    identity = uuid4().hex
                    path = directory / identity
                    record = Upload(
                        owner,
                        name,
                        image.mime,
                        len(image.body),
                        checksum,
                        self.clock() + self.ttl,
                        datetime.fromtimestamp(time.time() + self.ttl, UTC).isoformat(),
                        path,
                    )
                    with path.open("xb") as output:
                        staged[identity] = record
                        if output.write(image.body) != record.size:
                            raise OSError("Incomplete upload")
                    result.append(
                        {
                            "uploadId": identity,
                            "name": record.name,
                            "mime": record.mime,
                            "size": record.size,
                            "sha256": checksum,
                            "expiresAt": record.expires_at,
                        }
                    )
        except BaseException:
            try:
                for record in staged.values():
                    record.path.unlink(missing_ok=True)
            finally:
                self._finish(token, {})
            raise
        self._finish(token, staged)
        return result

    def _finish(self, token, staged):
        with self._locked():
            self.records.update(staged)
            del self._pending[token]
            self._idle.notify_all()

    def mark_saved(self, owner, refs):
        """A committed batch owns independent durable originals; reclaim only its temporary copies."""
        with self.lock:
            for ref in refs:
                identity = ref["uploadId"]
                record = self.records.get(identity)
                if record is not None and record.owner == owner:
                    self.saved.add(identity)

    @contextmanager
    def _originals(self, owner, refs):
        """Protect the selected files while unrelated accounts read or write."""
        if not isinstance(refs, list) or len(refs) > MAX_IMAGES:
            raise ValueError("一次最多识别或新增 4 张预约图片")
        selected = []
        with self._locked():
            self._prune()
            for ref in refs:
                if (
                    not isinstance(ref, dict)
                    or set(ref) != {"uploadId"}
                    or not isinstance(ref["uploadId"], str)
                    or not re.fullmatch(r"[a-f0-9]{32}", ref["uploadId"])
                ):
                    raise ValueError("预约图片引用格式无效")
                record = self.records.get(ref["uploadId"])
                if record is None or record.deadline <= self.clock():
                    raise UploadExpired()
                if not owner or record.owner != owner:
                    raise ValueError("预约图片引用不属于当前账号")
                selected.append((ref["uploadId"], record))
            if sum(record.size for _, record in selected) > MAX_TOTAL_BYTES:
                raise ValueError("预约图片合计不能超过 15 MiB")
            identities = {identity for identity, _ in selected}
            self._readers.update(identities)
        try:
            yield selected
        finally:
            with self._locked():
                for identity in identities:
                    self._readers[identity] -= 1
                    if not self._readers[identity]:
                        del self._readers[identity]
                self._idle.notify_all()

    def resolve(self, owner, refs):
        with self._originals(owner, refs) as selected:
            images = {}
            for identity, record in selected:
                if identity in images:
                    continue
                try:
                    with _upload_stage("read"), record.path.open("rb") as source:
                        body = source.read(record.size + 1)
                except FileNotFoundError:
                    with self._locked():
                        if self.records.get(identity) is record:
                            del self.records[identity]
                            self.saved.discard(identity)
                    raise UploadExpired() from None
                with _upload_stage("verify"):
                    image = RecognitionImage(record.name, record.mime, body)
                    if len(body) != record.size or image.sha256 != record.sha256:
                        raise ValueError("预约原图校验失败，请重新上传")
                    images[identity] = image
            return [images[identity] for identity, _ in selected]


UPLOADS = RecognitionUploads()


def request_images(payload, owner, *, raw_key="images", refs_key="imageRefs"):
    if raw_key in payload and payload[raw_key] != [] and refs_key in payload:
        raise ValueError("预约图片原文与引用不能同时提交")
    if refs_key in payload:
        return UPLOADS.resolve(owner, payload[refs_key])
    return decode_images(payload.get(raw_key, []))


def acknowledge_saved_images(payload, owner):
    if payload.get("recognitionImageRefs"):
        UPLOADS.mark_saved(owner, payload["recognitionImageRefs"])
