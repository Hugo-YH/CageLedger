import io
import json
import threading
import unittest
from datetime import UTC, datetime
from email.utils import format_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from server_app.services import ai


class AiTransportTests(unittest.TestCase):
    def test_redirects_never_send_credentials_to_target(self):
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                requests.append(("post", self.path))
                self.send_response(302)
                self.send_header("Location", redirect_url[0])
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self):
                requests.append(("get", self.path))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *args):
                pass

        source = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        target = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threads = [threading.Thread(target=server.serve_forever, daemon=True) for server in (source, target)]
        for thread in threads:
            thread.start()
        try:
            source_url = f"http://127.0.0.1:{source.server_port}/api"
            redirect_url = [f"http://127.0.0.1:{target.server_port}/destination"]
            with patch.object(ai, "DEEPSEEK_API_KEY", "test-only"), patch.object(ai, "DEEPSEEK_API_URL", source_url):
                for location in (redirect_url[0], source_url + "/same-origin"):
                    redirect_url[0] = location
                    with self.assertRaisesRegex(ValueError, "重定向"):
                        ai.deepseek_chat_json("rules", "text")
            self.assertEqual(requests, [("post", "/api"), ("post", "/api")])
        finally:
            for server in (source, target):
                server.shutdown()
                server.server_close()
            for thread in threads:
                thread.join()

    def test_oversized_success_and_error_are_bounded_and_closed(self):
        for status in (200, 400):
            with self.subTest(status=status):
                stream = io.BytesIO(b"x" * (ai._MAX_RESPONSE_BYTES + 10))
                with patch.object(ai, "DEEPSEEK_API_KEY", "test-only"):
                    if status == 200:
                        opener = patch.object(ai, "urlopen", return_value=stream)
                    else:
                        error = HTTPError("http://example.invalid", status, "error", {}, stream)
                        opener = patch.object(ai, "urlopen", side_effect=error)
                    with opener, self.assertRaisesRegex(ValueError, "响应过大"):
                        ai.deepseek_chat_json("rules", "text")
                self.assertTrue(stream.closed)

    def test_normal_response_and_bounded_error_preserve_messages(self):
        payload = {"choices": [{"message": {"content": '{"ok": true}'}}], "usage": {"total_tokens": 3}}
        stream = io.BytesIO(json.dumps(payload).encode())
        with patch.object(ai, "DEEPSEEK_API_KEY", "test-only"), patch.object(ai, "urlopen", return_value=stream):
            self.assertEqual(ai.deepseek_chat_json("rules", "text"), ({"ok": True}, {"total_tokens": 3}))
        self.assertTrue(stream.closed)
        stream = io.BytesIO(b"upstream detail")
        error = HTTPError("http://example.invalid", 400, "error", {}, stream)
        with patch.object(ai, "DEEPSEEK_API_KEY", "test-only"), patch.object(ai, "urlopen", side_effect=error):
            with self.assertRaisesRegex(ValueError, "HTTP 400 upstream detail"):
                ai.deepseek_chat_json("rules", "text")
        self.assertTrue(stream.closed)

    def test_sensitive_assistant_question_is_not_echoed_in_upstream_failure(self):
        prompt = "张三教授过去三个月的费用"
        stream = io.BytesIO(prompt.encode())
        error = HTTPError("http://example.invalid", 400, "error", {}, stream)
        with (
            patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
            patch.object(ai, "urlopen", side_effect=error),
            self.assertRaisesRegex(ValueError, "AI 查询接口返回 HTTP 400") as caught,
        ):
            ai.deepseek_chat_json("rules", prompt, sensitive_input=True)
        self.assertNotIn(prompt, str(caught.exception))
        self.assertTrue(stream.closed)

    def test_flash_uses_non_thinking_json_on_official_endpoint_only(self):
        response = b'{"choices":[{"message":{"content":"{}"}}]}'
        for url, official in (
            ("https://api.deepseek.com/chat/completions", True),
            ("https://gateway.invalid/chat", False),
        ):
            with (
                self.subTest(url=url),
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "DEEPSEEK_API_URL", url),
                patch.object(ai, "urlopen", return_value=io.BytesIO(response)) as send,
            ):
                ai.deepseek_chat_json("rules", "text", model="deepseek-flash", max_tokens=4096)
                body = json.loads(send.call_args.args[0].data)
                self.assertEqual(body["max_tokens"], 4096)
                self.assertEqual(body.get("thinking"), {"type": "disabled"} if official else None)

    def test_assistant_can_request_fast_pro_json_on_the_official_endpoint(self):
        response = b'{"choices":[{"message":{"content":"{}"}}]}'
        for url, fast, enabled in (
            ("https://api.deepseek.com/chat/completions", True, True),
            ("https://api.deepseek.com/chat/completions", False, False),
            ("https://gateway.invalid/chat", True, False),
        ):
            with (
                self.subTest(url=url, fast=fast),
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "DEEPSEEK_API_URL", url),
                patch.object(ai, "urlopen", return_value=io.BytesIO(response)) as send,
            ):
                ai.deepseek_chat_json("rules", "text", model="deepseek-v4-pro", fast_json=fast)
                self.assertEqual(
                    json.loads(send.call_args.args[0].data).get("thinking"), {"type": "disabled"} if enabled else None
                )

    def test_assistant_rejects_truncated_empty_invalid_and_non_object_outputs(self):
        for content, finish_reason, code in (
            ('{"ok":true}', "length", "model_truncated_response"),
            ("", "stop", "model_empty_response"),
            (None, "stop", "model_empty_response"),
            ("{}", "stop", "model_empty_response"),
            ("[]", "stop", "model_invalid_object"),
            ("{", "stop", "model_invalid_json"),
            ('{"ok": NaN}', "stop", "model_invalid_json"),
            ('{"ok": true, "ok": false}', "stop", "model_invalid_json"),
        ):
            body = {"choices": [{"message": {"content": content}, "finish_reason": finish_reason}]}
            stream = io.BytesIO(json.dumps(body).encode())
            with (
                self.subTest(content=content, finish_reason=finish_reason),
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "urlopen", return_value=stream),
                self.assertRaises(ai.ModelProtocolError) as caught,
            ):
                ai.deepseek_chat_json("rules", "text", strict_object=True)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(caught.exception.finish_reason, finish_reason)
            self.assertTrue(stream.closed)

    def test_provider_metrics_include_only_known_reason_and_numeric_usage(self):
        usage = {
            "total_tokens": 42,
            "prompt_tokens": 32,
            "completion_tokens": 10,
            "prompt_cache_hit_tokens": 21,
            "prompt_cache_miss_tokens": "private token count",
            "private_field": "private provider data",
        }
        body = {"choices": [{"message": {"content": '{"ok":true}'}, "finish_reason": "private reason"}], "usage": usage}
        stream = io.BytesIO(json.dumps(body).encode())
        with (
            patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
            patch.object(ai, "urlopen", return_value=stream),
            patch.object(ai, "emit_event") as event,
            self.assertRaises(ai.ModelResponseError) as caught,
        ):
            ai.deepseek_chat_json("rules", "private question", strict_object=True)
        self.assertEqual(caught.exception.code, "model_unexpected_finish")
        event.assert_called_once_with(
            "assistant_provider_response",
            finishReason="other",
            totalTokens=42,
            promptTokens=32,
            completionTokens=10,
            promptCacheHitTokens=21,
        )

    def test_rate_limit_retry_after_preserves_safe_category_and_timeout_is_transient(self):
        now = datetime(2026, 1, 1, tzinfo=UTC)
        retry_at = format_datetime(now.replace(second=2), usegmt=True)
        for header, delay in (("1", 1.0), (retry_at, 2.0), ("not an HTTP date", None)):
            stream = io.BytesIO(b"private upstream detail")
            error = HTTPError("https://example.invalid", 429, "rate-limit", {"Retry-After": header}, stream)
            with (
                self.subTest(header=header),
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "urlopen", side_effect=error),
                patch.object(ai, "datetime") as clock,
                self.assertRaises(ai.TransientModelResponse) as caught,
            ):
                clock.now.return_value = now
                ai.deepseek_chat_json("rules", "text", strict_object=True)
            self.assertEqual(caught.exception.http_status, 429)
            self.assertEqual(caught.exception.code, "model_rate_limited")
            self.assertEqual(caught.exception.retry_after, delay)
            self.assertNotIn("private", str(caught.exception))
            self.assertTrue(stream.closed)

        for error in (TimeoutError(), URLError(TimeoutError())):
            with (
                self.subTest(error=error),
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "urlopen", side_effect=error),
                self.assertRaises(ai.TransientModelResponse) as caught,
            ):
                ai.deepseek_chat_json("rules", "text", strict_object=True)
            self.assertEqual(caught.exception.code, "model_timeout")

    def test_large_valid_response_below_limit_is_accepted(self):
        payload = {"choices": [{"message": {"content": '{"ok": true}'}}], "padding": "x" * (2 * 1024 * 1024)}
        stream = io.BytesIO(json.dumps(payload).encode())
        with patch.object(ai, "DEEPSEEK_API_KEY", "test-only"), patch.object(ai, "urlopen", return_value=stream):
            self.assertEqual(ai.deepseek_chat_json("rules", "text"), ({"ok": True}, {}))
        self.assertTrue(stream.closed)

    def test_upstream_error_scrubs_key_url_and_bearer_before_truncation(self):
        key = "test-secret-only"
        url = "https://example.invalid/private/api"
        detail = ("x" * 290) + f" {key} {url} {url.replace('/', r'\/')} Bearer another-secret"
        stream = io.BytesIO(detail.encode())
        error = HTTPError(url, 400, "error", {}, stream)
        with (
            patch.object(ai, "DEEPSEEK_API_KEY", key),
            patch.object(ai, "DEEPSEEK_API_URL", url),
            patch.object(ai, "urlopen", side_effect=error),
            self.assertRaises(ValueError) as caught,
        ):
            ai.deepseek_chat_json("rules", "text")
        text = str(caught.exception)
        self.assertIn("HTTP 400", text)
        self.assertNotIn(key, text)
        self.assertNotIn("test-secr", text)
        self.assertNotIn(url, text)
        self.assertNotIn("another-secret", text)
        self.assertIs(caught.exception.__cause__, error)
        self.assertTrue(stream.closed)

        for echoed in (f"{url} {key} Bearer another-secret", url.replace("/", "\\/")):
            stream = io.BytesIO(echoed.encode())
            error = HTTPError(url, 400, "error", {}, stream)
            with (
                patch.object(ai, "DEEPSEEK_API_KEY", key),
                patch.object(ai, "DEEPSEEK_API_URL", url),
                patch.object(ai, "urlopen", side_effect=error),
                self.assertRaises(ValueError) as caught,
            ):
                ai.deepseek_chat_json("rules", "text")
            self.assertNotIn(key, str(caught.exception))
            self.assertNotIn(url, str(caught.exception))
            self.assertNotIn("example.invalid", str(caught.exception))
            self.assertNotIn("another-secret", str(caught.exception))

    def test_connection_error_hides_reason_and_preserves_cause(self):
        error = URLError("/private/internal/location")
        with (
            patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
            patch.object(ai, "urlopen", side_effect=error),
            self.assertRaises(ValueError) as caught,
        ):
            ai.deepseek_chat_json("rules", "text")
        self.assertIn("无法连接 DeepSeek", str(caught.exception))
        self.assertNotIn("/private/internal/location", str(caught.exception))
        self.assertIs(caught.exception.__cause__, error)

    def test_invalid_outer_responses_are_safe_and_usage_is_a_dict(self):
        invalid = [
            [],
            None,
            {},
            {"choices": []},
            {"choices": [None]},
            {"choices": [{"message": []}]},
            {"choices": [{"message": {"content": None}}]},
        ]
        for response in invalid:
            with self.subTest(response=response):
                stream = io.BytesIO(json.dumps(response).encode())
                with (
                    patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                    patch.object(ai, "urlopen", return_value=stream),
                    self.assertRaisesRegex(ValueError, "响应无效"),
                ):
                    ai.deepseek_chat_json("rules", "text")
                self.assertTrue(stream.closed)
        for usage in ([], "invalid", 3, None):
            payload = {"choices": [{"message": {"content": '{"ok": true}'}}], "usage": usage}
            with (
                patch.object(ai, "DEEPSEEK_API_KEY", "test-only"),
                patch.object(ai, "urlopen", return_value=io.BytesIO(json.dumps(payload).encode())),
            ):
                self.assertEqual(ai.deepseek_chat_json("rules", "text"), ({"ok": True}, {}))


if __name__ == "__main__":
    unittest.main()
