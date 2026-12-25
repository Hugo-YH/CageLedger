import gzip
import io
import tempfile
import unittest
from pathlib import Path

from server_app.performance import request_stages, request_timings
from server_app.static import _send_static_file


class _StaticHandler:
    def __init__(self):
        self.headers = {"Accept-Encoding": "gzip"}
        self.response_status = None
        self.response_headers = {}
        self.wfile = io.BytesIO()

    def send_response(self, status):
        self.response_status = status

    def send_header(self, key, value):
        self.response_headers[key] = value

    def end_headers(self):
        return None


class StaticAssetTests(unittest.TestCase):
    def test_uses_fresh_precompressed_asset_for_gzip_clients(self):
        raw = b"CageLedger static asset" * 200
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "bundle.js"
            target.write_bytes(raw)
            precompressed = gzip.compress(raw, compresslevel=1)
            compressed_target = target.with_name(f"{target.name}.gz")
            compressed_target.write_bytes(precompressed)

            handler = _StaticHandler()
            with request_stages():
                self.assertTrue(_send_static_file(handler, target))
                self.assertEqual(request_timings()["assetSource"], "precompressed")
                self.assertEqual(set(request_timings()["stageMs"]), {"asset.metadata", "asset.read"})

        self.assertEqual(handler.response_headers["Content-Encoding"], "gzip")
        self.assertEqual(handler.wfile.getvalue(), precompressed)
        self.assertEqual(gzip.decompress(handler.wfile.getvalue()), raw)

    def test_asset_timings_distinguish_compression_cache_and_revalidation_without_filenames(self):
        raw = b"private-content" * 200
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "private-name.js"
            target.write_bytes(raw)
            tag = ""
            for source in ("dynamic_gzip", "memory", "not_modified", "disk"):
                handler = _StaticHandler()
                if source == "not_modified":
                    handler.headers["If-None-Match"] = tag
                if source == "disk":
                    handler.headers.clear()
                with request_stages():
                    self.assertTrue(_send_static_file(handler, target))
                    fields = request_timings()
                    self.assertEqual(fields["assetSource"], source)
                    self.assertEqual("asset.compress" in fields["stageMs"], source == "dynamic_gzip")
                    self.assertEqual("asset.read" in fields["stageMs"], source in ("dynamic_gzip", "disk"))
                    self.assertNotIn("private", str(fields))
                tag = handler.response_headers["ETag"]
                if source == "not_modified":
                    self.assertEqual(handler.response_status, 304)
                else:
                    data = handler.wfile.getvalue()
                    self.assertEqual(data if source == "disk" else gzip.decompress(data), raw)


if __name__ == "__main__":
    unittest.main()
