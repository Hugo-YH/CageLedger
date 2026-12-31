import base64
import hashlib
import sqlite3
import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
from pathlib import Path
from random import Random
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image

from server_app.domains.intake import recognition_uploads as uploads
from server_app.domains.intake.recognition_uploads import RecognitionBusy, RecognitionUploads, UploadExpired
from server_app.domains.state import intake_commands
from server_app.performance import request_stages, request_timings
from server_app.web import intake_ai
from tests import test_intake_recognition_images as image_fixtures
from tests.test_intake_recognition_images import ACTOR, batch, image_input, sample_result


def original(name="预约.png", color="red"):
    item = image_input(color, name)
    return name, base64.b64decode(item["dataUrl"].split(",", 1)[1])


def reference(item):
    return {"uploadId": item["uploadId"]}


def large_jpeg():
    out = BytesIO()
    pixels = Random(107).randbytes(1024 * 1024 * 3)
    Image.frombytes("RGB", (1024, 1024), pixels).save(out, format="JPEG", quality=95)
    return out.getvalue()


class RecognitionUploadTests(unittest.TestCase):
    def setUp(self):
        self.now = 10
        self.store = RecognitionUploads(ttl=30, clock=lambda: self.now)
        self.addCleanup(self.store.close)

    def test_first_webp_upload_does_not_initialize_unrelated_pillow_decoders(self):
        image = BytesIO()
        Image.new("RGB", (12, 12), "blue").save(image, format="WEBP")
        # Saving the fixture registers WebP in this interpreter. Check the first
        # decode in a fresh process without resetting Pillow's shared registry.
        check = """
import sys
from unittest.mock import patch
from PIL import Image
from server_app.domains.intake.recognition_images import validate_image

with patch.object(Image, "init", side_effect=AssertionError("all image plugins loaded")):
    result = validate_image("wrong-extension.png", sys.stdin.buffer.read())
print(result.mime)
"""
        result = subprocess.run(
            [sys.executable, "-B", "-c", check],
            cwd=Path(__file__).resolve().parents[1],
            input=image.getvalue(),
            stdout=subprocess.PIPE,
            check=True,
        )
        self.assertEqual(result.stdout.strip(), b"image/webp")

    def test_webp_header_does_not_bypass_full_validation_or_static_image_requirement(self):
        image = BytesIO()
        with Image.new("RGB", (12, 12), "red") as first, Image.new("RGB", (12, 12), "blue") as second:
            first.save(image, format="WEBP", save_all=True, append_images=[second], duration=100)
        animated = image.getvalue()
        with self.assertRaisesRegex(ValueError, "静态图片"):
            self.store.add("A", [("animated.webp", animated)])
        with self.assertRaisesRegex(ValueError, "损坏或无法读取"):
            self.store.add("A", [("truncated.webp", animated[:16])])
        self.assertEqual(self.store.records, {})

    def test_account_owned_originals_keep_order_and_reuse_validation_but_always_verify_bytes(self):
        a, b = original("../红色.png"), original("蓝色.png", "blue")
        receipts = self.store.add(ACTOR["id"], [a, b])
        refs = [reference(item) for item in receipts]
        with (
            request_stages(),
            patch.object(uploads, "validate_image", side_effect=AssertionError("already validated")),
        ):
            decoded = self.store.resolve(ACTOR["id"], refs[::-1])
            stages = request_timings()["stageMs"]
            self.assertIn("intake_upload.read", stages)
            self.assertIn("intake_upload.verify", stages)
            self.assertNotIn("intake_upload.validate", stages)
        self.assertEqual([(item.name, item.body) for item in decoded], [(b[0], b[1]), ("红色.png", a[1])])
        self.assertEqual(receipts[0]["sha256"], hashlib.sha256(a[1]).hexdigest())
        with self.assertRaisesRegex(ValueError, "当前账号"):
            self.store.resolve("another-account", refs)
        record = self.store.records[refs[0]["uploadId"]]
        record.path.write_bytes(b"X" + a[1][1:])
        with self.assertRaisesRegex(ValueError, "校验失败"):
            self.store.resolve(ACTOR["id"], refs)

    def test_expiration_prunes_files_and_invalid_refs_do_not_read_paths(self):
        receipt = self.store.add(ACTOR["id"], [original()])[0]
        path = self.store.records[receipt["uploadId"]].path
        self.now += 31
        with self.assertRaises(UploadExpired):
            self.store.resolve(ACTOR["id"], [reference(receipt)])
        self.assertFalse(path.exists())
        for ref in ({"uploadId": "../source"}, {"uploadId": receipt["uploadId"], "name": "override"}, None):
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                self.store.resolve(ACTOR["id"], [ref])
        with self.assertRaises(UploadExpired):
            RecognitionUploads().resolve(ACTOR["id"], [reference(receipt)])

    def test_exclusive_create_failure_keeps_previous_owned_upload_unchanged(self):
        with patch.object(uploads, "uuid4", return_value=SimpleNamespace(hex="a" * 32)):
            first = self.store.add(ACTOR["id"], [original()])[0]
            path = self.store.records[first["uploadId"]].path
            with self.assertRaises(FileExistsError):
                self.store.add(ACTOR["id"], [original("other.png", "blue")])
        self.assertEqual(path.read_bytes(), original()[1])
        self.assertEqual(self.store.resolve(ACTOR["id"], [reference(first)])[0].body, original()[1])

    def test_capacity_is_bounded_and_invalid_batch_does_not_leave_partial_uploads(self):
        store = RecognitionUploads(max_files=1)
        self.addCleanup(store.close)
        first = store.add(ACTOR["id"], [original()])[0]
        with self.assertRaises(RecognitionBusy):
            store.add(ACTOR["id"], [original("new.png")])
        self.assertEqual(store.resolve(ACTOR["id"], [reference(first)])[0].body, original()[1])
        with self.assertRaises(ValueError):
            self.store.add(ACTOR["id"], [original(), ("broken.png", b"not an image")])
        self.assertEqual(self.store.records, {})
        store.mark_saved(ACTOR["id"], [reference(first)])
        replacement = store.add(ACTOR["id"], [original("next.png")])[0]
        self.assertNotEqual(first["uploadId"], replacement["uploadId"])
        with self.assertRaises(UploadExpired):
            store.resolve(ACTOR["id"], [reference(first)])

    def test_slow_writer_reserves_quota_without_blocking_reads_or_exposing_partial_files(self):
        store = RecognitionUploads(max_files=2)
        self.addCleanup(store.close)
        first = store.add("A", [original()])[0]
        writing, resume = Event(), Event()
        actual_open = Path.open

        def delayed(path, mode, *args, **kwargs):
            if mode == "xb":
                writing.set()
                self.assertTrue(resume.wait(10))
            return actual_open(path, mode, *args, **kwargs)

        with ThreadPoolExecutor(max_workers=3) as pool, patch.object(Path, "open", delayed):
            pending = pool.submit(store.add, "B", [original("slow.png")])
            try:
                self.assertTrue(writing.wait(5))
                read = pool.submit(store.resolve, "A", [reference(first)])
                self.assertEqual(read.result(timeout=2)[0].body, original()[1])
                self.assertEqual(list(store.records), [first["uploadId"]])
                extra = pool.submit(store.add, "C", [original()])
                with self.assertRaises(RecognitionBusy):
                    extra.result(timeout=2)
                closing = pool.submit(store.close)
                self.assertTrue(Path(store.directory.name).is_dir())
            finally:
                resume.set()
            self.assertEqual(pending.result(timeout=3)[0]["name"], "slow.png")
            closing.result(timeout=3)
        self.assertEqual(store.records, {})
        self.assertIsNone(store.directory)

    def test_identical_inputs_share_decoding_but_keep_separate_names_files_and_full_quota(self):
        store = RecognitionUploads(max_files=2)
        self.addCleanup(store.close)
        first = original("a.png")
        second = ("../b.jpg", bytes(bytearray(first[1])))
        with patch.object(uploads, "validate_image", wraps=uploads.validate_image) as decode:
            receipts = store.add("A", [first, second])
            self.assertEqual(decode.call_count, 1)
        self.assertEqual([(r["name"], r["mime"]) for r in receipts], [("a.png", "image/png"), ("b.jpg", "image/png")])
        self.assertNotEqual(receipts[0]["uploadId"], receipts[1]["uploadId"])
        self.assertEqual(len(list(Path(store.directory.name).iterdir())), 2)
        with self.assertRaises(RecognitionBusy):
            store.add("B", [first])
        with self.assertRaises(ValueError):
            self.store.add("A", [first, ("bad.png", bytearray(first[1]))])

    def test_large_original_finishes_hash_and_decode_before_storage_and_keeps_request_timings(self):
        body = large_jpeg()
        self.assertGreater(len(body), 1024**2)
        hashing, decoded = Event(), Event()
        digest = hashlib.sha256
        validate = uploads.validate_image

        def delayed_hash(data):
            hashing.set()
            self.assertTrue(decoded.wait(5))
            self.assertIsNone(self.store.directory)
            return digest(data)

        def full_decode(name, content):
            self.assertTrue(hashing.wait(5))
            image = validate(name, content)
            decoded.set()
            return image

        with (
            request_stages(),
            patch.object(uploads.hashlib, "sha256", delayed_hash),
            patch.object(uploads, "validate_image", full_decode),
        ):
            receipt = self.store.add("A", [("../large.png", body)])[0]
            stages = request_timings()["stageMs"]
        self.assertIn("intake_upload.hash", stages)
        self.assertIn("intake_upload.validate", stages)
        self.assertEqual(receipt["mime"], "image/jpeg")
        self.assertEqual(receipt["name"], "large.png")
        self.assertEqual(receipt["sha256"], digest(body).hexdigest())
        self.assertEqual(self.store.resolve("A", [reference(receipt)])[0].body, body)

    def test_large_single_image_rejects_truncated_scan_or_checksum_failure_without_staging(self):
        body = large_jpeg()
        with self.assertRaisesRegex(ValueError, "损坏"):
            self.store.add("A", [("bad.jpg", body[:-2])])
        with patch.object(uploads.hashlib, "sha256", side_effect=OSError("digest failed")), self.assertRaises(OSError):
            self.store.add("A", [("bad.jpg", body)])
        self.assertIsNone(self.store.directory)
        self.assertFalse(self.store.records)
        self.assertFalse(self.store._pending)

    def test_slow_original_read_does_not_block_other_accounts_or_allow_reclamation(self):
        store = RecognitionUploads(max_files=3, ttl=30, clock=lambda: self.now)
        self.addCleanup(store.close)
        first = store.add("A", [original()])[0]
        second = store.add("B", [original("other.png", "blue")])[0]
        path = store.records[first["uploadId"]].path
        reading, resume = Event(), Event()
        actual_open = Path.open

        def delayed(candidate, mode, *args, **kwargs):
            if candidate == path and mode == "rb":
                reading.set()
                self.assertTrue(resume.wait(10))
            return actual_open(candidate, mode, *args, **kwargs)

        with ThreadPoolExecutor(max_workers=4) as pool, patch.object(Path, "open", delayed):
            inflight = pool.submit(store.resolve, "A", [reference(first)])
            try:
                self.assertTrue(reading.wait(5))
                other = pool.submit(store.resolve, "B", [reference(second)])
                self.assertEqual(other.result(timeout=2)[0].name, "other.png")
                store.mark_saved("A", [reference(first)])
                added = pool.submit(store.add, "C", [original("new.png")])
                self.assertEqual(added.result(timeout=2)[0]["name"], "new.png")
                self.assertTrue(path.exists())
                with self.assertRaises(RecognitionBusy):
                    store.add("D", [original()])
                self.now += 31
                with self.assertRaises(UploadExpired):
                    store.resolve("A", [reference(first)])
                closing = pool.submit(store.close)
                self.assertTrue(path.is_file())
                self.assertFalse(closing.done())
            finally:
                resume.set()
            self.assertEqual(inflight.result(timeout=3)[0].body, original()[1])
            closing.result(timeout=3)
        self.assertFalse(path.exists())
        self.assertFalse(store._readers)

    def test_invalid_batch_never_reads_any_file_and_io_errors_release_readers(self):
        a = self.store.add("A", [original()])[0]
        b = self.store.add("B", [original()])[0]
        with patch.object(Path, "open", side_effect=AssertionError("read before authorization")):
            with self.assertRaisesRegex(ValueError, "当前账号"):
                self.store.resolve("A", [reference(a), reference(b)])
        path = self.store.records[a["uploadId"]].path
        with patch.object(Path, "open", side_effect=OSError("disk busy")), self.assertRaises(OSError):
            self.store.resolve("A", [reference(a)])
        self.assertFalse(self.store._readers)
        path.unlink()
        with self.assertRaises(UploadExpired):
            self.store.resolve("A", [reference(a)])
        self.assertFalse(self.store._readers)
        self.assertNotIn(a["uploadId"], self.store.records)

    def test_failed_later_original_releases_both_files_and_the_entire_reservation(self):
        store = RecognitionUploads(max_files=2)
        self.addCleanup(store.close)
        images = [original("one.png"), original("two.png")]
        with patch.object(uploads, "uuid4", return_value=SimpleNamespace(hex="f" * 32)):
            with self.assertRaises(FileExistsError):
                store.add("A", images)
        self.assertEqual(list(Path(store.directory.name).iterdir()), [])
        self.assertEqual(store.records, {})
        self.assertEqual(len(store.add("A", images)), 2)

    def test_multipart_upload_authenticates_before_read_and_ai_receives_referenced_originals(self):
        handler = Mock(headers={"Content-Type": "multipart/form-data; boundary=synthetic"})
        handler.current_user.return_value = None
        self.assertEqual(intake_ai.intake_recognition_upload_handler(handler, {}).status, 401)
        handler.read_raw_body.assert_not_called()
        handler.current_user.return_value = ACTOR
        jpeg = BytesIO()
        Image.new("RGB", (12, 12), "red").save(jpeg, format="JPEG")
        files = [("one.png", jpeg.getvalue()), original("two.png", "blue")]
        handler.read_raw_body.return_value = (
            b"".join(
                b'--synthetic\r\nContent-Disposition: form-data; name="file"; filename="'
                + name.encode()
                + b'"\r\nContent-Type: image/png\r\n\r\n'
                + content
                + b"\r\n"
                for name, content in files
            )
            + b"--synthetic--\r\n"
        )
        with patch.object(intake_ai, "UPLOADS", self.store), patch.object(uploads, "UPLOADS", self.store):
            response = intake_ai.intake_recognition_upload_handler(handler, {})
            self.assertEqual(response.status, 201)
            receipts = response.payload["items"]
            self.assertEqual(
                [(item["name"], item["mime"], item["size"], item["sha256"]) for item in receipts],
                [
                    (name, mime, len(content), hashlib.sha256(content).hexdigest())
                    for (name, content), mime in zip(files, ["image/jpeg", "image/png"], strict=True)
                ],
            )
            refs = [reference(item) for item in receipts]
            handler.read_json_body.return_value = {"imageRefs": refs}
            with patch(
                "server_app.domains.intake.ai_parse.deepseek_chat_json", return_value=(sample_result(), {})
            ) as ai:
                parsed = intake_ai.intake_ai_parse_handler(handler, {})
            self.assertEqual(parsed.status, 200)
            image_urls = ai.call_args.kwargs["image_urls"]
            self.assertEqual(
                [url.split(",", 1)[0] for url in image_urls], ["data:image/jpeg;base64", "data:image/png;base64"]
            )
            self.assertEqual(
                [base64.b64decode(url.split(",", 1)[1]) for url in image_urls], [body for _, body in files]
            )
            self.assertEqual(
                [item["sha256"] for item in parsed.payload["recognition"]["inputImages"]],
                [item["sha256"] for item in receipts],
            )
            self.now += 31
            with patch("server_app.domains.intake.ai_parse.deepseek_chat_json") as ai:
                expired = intake_ai.intake_ai_parse_handler(handler, {})
            self.assertEqual((expired.status, expired.payload["code"]), (410, "INTAKE_UPLOAD_EXPIRED"))
            ai.assert_not_called()


class ReferencedImagePersistenceTests(unittest.TestCase):
    # Reuse only setup/helpers, without rediscovering the existing persistence cases.
    setUp = image_fixtures.ImagePersistenceTests.setUp
    connect = image_fixtures.ImagePersistenceTests.connect
    save = image_fixtures.ImagePersistenceTests.save
    stored_files = image_fixtures.ImagePersistenceTests.stored_files

    def test_reference_save_preserves_originals_without_base64_or_upload_ids_in_business_payload(self):
        store = RecognitionUploads()
        self.addCleanup(store.close)
        receipt = store.add(ACTOR["id"], [original()])[0]
        with patch.object(uploads, "UPLOADS", store):
            saved = self.save(batch(), recognitionImageRefs=[reference(receipt)])
        self.assertEqual(saved["recognition"]["images"][0]["sha256"], receipt["sha256"])
        self.assertEqual(self.stored_files()[0].read_bytes(), original()[1])
        self.assertNotIn("recognitionImageRefs", saved)
        self.assertNotIn("recognitionImages", saved)

    def test_file_digest_is_verified_once_per_save_and_before_taking_the_database_lock(self):
        store = RecognitionUploads()
        self.addCleanup(store.close)
        name, body = original()
        receipt = store.add(ACTOR["id"], [(name, body)])[0]
        digest = hashlib.sha256
        begin = intake_commands.begin_write
        calls = []

        def observe(value=b"", *args, **kwargs):
            if value == body:
                calls.append("hash")
            return digest(value, *args, **kwargs)

        def lock(*args, **kwargs):
            calls.append("lock")
            return begin(*args, **kwargs)

        with (
            patch.object(uploads, "UPLOADS", store),
            patch.object(hashlib, "sha256", observe),
            patch.object(intake_commands, "begin_write", lock),
        ):
            saved = self.save(batch(), recognitionImageRefs=[reference(receipt)])
            self.assertEqual(calls, ["hash", "lock"])
            self.assertEqual(saved["recognition"]["images"][0]["sha256"], receipt["sha256"])
            store.resolve(ACTOR["id"], [reference(receipt)])
            self.assertEqual(calls, ["hash", "lock", "hash"])

    def test_file_fsync_occurs_before_sqlite_write_lock_and_later_failure_removes_owned_files(self):
        from server_app.domains.intake import recognition_images

        fsync = recognition_images.os.fsync
        probes = []

        def write_without_lock(fd):
            with closing(sqlite3.connect(self.path, timeout=0)) as competing:
                competing.execute("BEGIN IMMEDIATE")
                competing.rollback()
                probes.append(True)
            fsync(fd)

        with patch.object(recognition_images.os, "fsync", side_effect=write_without_lock):
            self.save(batch("outside-lock"), recognitionImages=[image_input()])
        self.assertEqual(probes, [True])
        before = set(self.stored_files())
        with patch.object(intake_commands, "begin_write", side_effect=RuntimeError("interrupted")):
            with self.assertRaisesRegex(RuntimeError, "interrupted"):
                self.save(batch("failed-attempt"), recognitionImages=[image_input("blue")])
        self.assertEqual(set(self.stored_files()), before)

    def test_expired_reference_fails_before_file_preparation_or_business_transaction(self):
        with (
            patch.object(uploads, "UPLOADS", RecognitionUploads()),
            patch.object(intake_commands, "begin_write") as begin,
        ):
            with self.assertRaises(UploadExpired):
                self.save(batch(), recognitionImageRefs=[{"uploadId": "a" * 32}])
        begin.assert_not_called()
        self.assertEqual(self.stored_files(), [])
