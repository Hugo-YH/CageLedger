import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from server_app.domains.intake import strain_standard
from server_app.web.intake_strain import intake_strain_standardize_handler


class FakeHandler:
    def __init__(self, user, body=None, error=None):
        self.user = user
        self.body = body or {}
        self.error = error

    def current_user(self):
        return self.user

    def read_json_body(self):
        if self.error:
            raise self.error
        return self.body


class IntakeStrainHandlerTests(unittest.TestCase):
    def test_concurrent_first_lookups_share_one_complete_index(self):
        ready = threading.Barrier(3)

        def lookup():
            ready.wait(timeout=3)
            return strain_standard.standardize_strain("B6.Cg-Foxn1<nu>/J")

        with (
            patch.object(strain_standard, "_index_map", None),
            patch.object(strain_standard, "_INDEX_PATH", wraps=strain_standard._INDEX_PATH) as source,
            ThreadPoolExecutor(max_workers=3) as pool,
        ):
            results = [pool.submit(lookup) for _ in range(3)]
            self.assertEqual([task.result(timeout=5) for task in results], ["B6.Cg-Foxn1<nu>/J"] * 3)
            source.read_text.assert_called_once_with(encoding="utf-8")

    def test_failed_index_load_can_retry_without_publishing_partial_data(self):
        with patch.object(strain_standard, "_index_map", None), patch.object(strain_standard, "_INDEX_PATH") as source:
            source.read_text.side_effect = ['{"entries":[["abc","old"],["malformed"]]}', '{"entries":[["abc","new"]]}']
            with self.assertRaises(ValueError):
                strain_standard.standardize_strain("abc")
            self.assertIsNone(strain_standard._index_map)
            self.assertEqual(strain_standard.standardize_strain("abc"), "new")
            self.assertEqual(strain_standard.standardize_strain("abc"), "new")
            self.assertEqual(source.read_text.call_count, 2)

    def test_requires_login(self):
        response = intake_strain_standardize_handler(FakeHandler(None), {})
        self.assertEqual(response.status, 401)
        self.assertEqual(response.payload, {"error": "请先登录"})

    def test_resolves_full_mgi_index_server_side(self):
        response = intake_strain_standardize_handler(FakeHandler({"id": "user-1"}, {"strain": "B6.Cg-Foxn1<nu>/J"}), {})
        self.assertEqual(response.status, 200)
        self.assertEqual(response.payload, {"item": "B6.Cg-Foxn1<nu>/J"})

    def test_rejects_invalid_json(self):
        response = intake_strain_standardize_handler(
            FakeHandler({"id": "user-1"}, error=ValueError("请求体必须是 JSON")), {}
        )
        self.assertEqual(response.status, 400)
        self.assertEqual(response.payload, {"error": "请求体必须是 JSON"})


if __name__ == "__main__":
    unittest.main()
