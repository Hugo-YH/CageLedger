"""Gitea transport, retry safety and trust-boundary tests."""

import ssl
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

from server_app.domains.administration import system
from server_app.domains.feedback.gitea import Client, ConnectionSetupError, RemoteError
from tests.feedback_fixtures import REPOSITORY


class ClientTests(unittest.TestCase):
    def response(self, body=b"{}"):
        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = body
        return response

    def test_conditional_reads_still_contact_remote_and_return_independent_objects(self):
        client = Client(REPOSITORY, "mock-token")
        first = self.response(b'{"body":"original"}')
        first.headers = {"ETag": 'W/"one"'}
        with patch.object(
            client.opener, "open", side_effect=[first, HTTPError(REPOSITORY, 304, "unchanged", {}, None)]
        ) as opened:
            result = client.request("GET", "/issues/1")
            result["body"] = "local mutation"
            self.assertEqual(client.request("GET", "/issues/1"), {"body": "original"})
            self.assertEqual(opened.call_count, 2)
            self.assertEqual(opened.call_args.args[0].get_header("If-none-match"), 'W/"one"')
        with patch.object(client.opener, "open", return_value=self.response()):
            client.request("POST", "/issues", {})
        self.assertFalse(client._reads)
        with patch.object(client.opener, "open", side_effect=HTTPError(REPOSITORY, 304, "unexpected", {}, None)):
            with self.assertRaises(RemoteError):
                client.request("GET", "/issues/1")

    def test_conditional_read_cache_is_bounded_and_auth_failure_discards_it(self):
        client = Client(REPOSITORY, "mock-token")
        response = self.response(b'{"value":1}')
        response.headers = {"ETag": '"one"'}
        with patch.object(client.opener, "open", return_value=response):
            for number in range(130):
                client.request("GET", f"/issues/{number}")
        self.assertEqual(len(client._reads), 128)
        self.assertNotIn("/issues/0", client._reads)
        large = self.response(b'{"body":"' + b"x" * (3 * 1024 * 1024) + b'"}')
        large.headers = {"ETag": '"large"'}
        with patch.object(client.opener, "open", return_value=large):
            for number in range(4):
                client.request("GET", f"/large/{number}")
        self.assertLessEqual(client._read_bytes, 8 * 1024 * 1024)
        self.assertEqual(len(client._reads), 2)
        with patch.object(client.opener, "open", side_effect=HTTPError(REPOSITORY, 403, "denied", {}, None)):
            with self.assertRaises(RemoteError):
                client.request("GET", "/large/3")
        self.assertFalse(client._reads)
        self.assertEqual(client._read_bytes, 0)
        self.assertTrue(client.auth_blocked)

    def test_conditional_asset_needs_verified_bytes_and_preserves_url_boundary(self):
        client = Client(REPOSITORY, "mock-token")
        url = client.base + "/attachments/id"
        with patch.object(client.opener, "open", side_effect=HTTPError(url, 304, "unchanged", {}, None)) as opened:
            self.assertEqual(
                client.download_asset_version(url, validator='"one"', cached=b"image"), (b"image", '"one"')
            )
            self.assertEqual(opened.call_args.args[0].get_header("If-none-match"), '"one"')
            with self.assertRaises(RemoteError):
                client.download_asset_version(url, validator='"one"', cached=None)
            self.assertIsNone(opened.call_args.args[0].get_header("If-none-match"))
        with patch.object(client.opener, "open") as opened:
            with self.assertRaises(RemoteError):
                client.download_asset_version(
                    "https://other.invalid/attachments/id", validator='"one"', cached=b"image"
                )
            opened.assert_not_called()

    def test_get_retries_transient_connection_and_response_timeouts(self):
        client = Client(REPOSITORY, "mock-token")
        for reason in (TimeoutError("read timed out"), ConnectionResetError("reset")):
            with (
                self.subTest(reason=type(reason).__name__),
                patch.object(
                    client.opener, "open", side_effect=[URLError(reason), self.response(b'{"number":1}')]
                ) as opened,
            ):
                self.assertEqual(client.request("GET", "/issues/1"), {"number": 1})
                self.assertEqual(opened.call_count, 2)

    def test_retries_keep_original_destination_when_proxy_handler_mutates_request(self):
        client = Client("https://example.test/hugo/cageledger", "mock-token")
        seen = []

        def opened(request, timeout):
            seen.append((request.type, request.host, request._tunnel_host, request.get_header("Authorization")))
            request.set_proxy("proxy.invalid:8080", "http")
            if len(seen) < 3:
                raise URLError(ConnectionSetupError(TimeoutError()))
            return self.response(b'{"number":1}')

        with patch.object(client.opener, "open", side_effect=opened):
            self.assertEqual(client.request("POST", "/issues", {"title": "test"}), {"number": 1})
        self.assertEqual(seen, [("https", "example.test", None, "token mock-token")] * 3)

    def test_get_retries_are_bounded_and_do_not_leak_transport_details(self):
        client = Client(REPOSITORY, "mock-token")
        with (
            patch.object(
                client.opener, "open", side_effect=URLError(TimeoutError("sensitive transport detail"))
            ) as opened,
            self.assertRaises(RemoteError) as result,
        ):
            client.request("GET", "/issues/1")
        self.assertEqual(opened.call_count, 3)
        self.assertFalse(result.exception.uncertain)
        self.assertNotIn("sensitive", str(result.exception))

    def test_durable_worker_read_yields_timeout_to_the_queue_and_classifies_http_errors(self):
        client = Client(REPOSITORY, "mock-token", get_attempts=1)
        cases = (
            (URLError(TimeoutError("private transport detail")), "network_timeout", None, False),
            (HTTPError(REPOSITORY, 502, "upstream", {}, None), "remote_http", 502, False),
            (HTTPError(REPOSITORY, 403, "denied", {}, None), "remote_http", 403, True),
        )
        for failure, category, status, permanent in cases:
            with (
                self.subTest(status=status),
                patch.object(client.opener, "open", side_effect=failure) as opened,
                self.assertRaises(RemoteError) as result,
            ):
                client.request("GET", "/issues/1")
            opened.assert_called_once()
            self.assertEqual(opened.call_args.kwargs["timeout"], 10)
            self.assertEqual((result.exception.category, result.exception.http_status), (category, status))
            self.assertEqual(result.exception.permanent, permanent)
            self.assertNotIn("private", str(result.exception))

    def test_tls_handshake_timeout_before_post_is_retryable_not_uncertain(self):
        client = Client("https://example.test/hugo/cageledger", "mock-token")
        with (
            patch(
                "http.client.HTTPSConnection.connect", side_effect=TimeoutError("TLS handshake timed out")
            ) as connect,
            self.assertRaises(RemoteError) as result,
        ):
            client.request("POST", "/issues", {"title": "test"})
        self.assertEqual(connect.call_count, 3)
        self.assertFalse(result.exception.uncertain)
        self.assertFalse(result.exception.permanent)

    def test_post_retries_only_confirmed_unsent_connection_failure(self):
        client = Client(REPOSITORY, "mock-token")
        with patch.object(
            client.opener,
            "open",
            side_effect=[URLError(ConnectionSetupError(TimeoutError())), self.response(b'{"number":1}')],
        ) as opened:
            self.assertEqual(client.request("POST", "/issues", {"title": "test"}), {"number": 1})
            self.assertEqual(opened.call_count, 2)

    def test_post_response_timeout_does_not_repeat_remote_write(self):
        client = Client(REPOSITORY, "mock-token")
        response = self.response()
        response.read.side_effect = TimeoutError("response lost after write")
        with (
            patch.object(client.opener, "open", return_value=response) as opened,
            self.assertRaises(RemoteError) as result,
        ):
            client.request("POST", "/issues", {"title": "test"})
        self.assertEqual(opened.call_count, 1)
        self.assertTrue(result.exception.uncertain)

    def test_tls_certificate_verification_is_preserved_without_retry(self):
        client = Client("https://example.test/hugo/cageledger", "mock-token")
        with (
            patch(
                "http.client.HTTPSConnection.connect", side_effect=ssl.SSLCertVerificationError("invalid certificate")
            ) as connect,
            self.assertRaises(RemoteError) as result,
        ):
            client.request("POST", "/issues", {"title": "test"})
        self.assertEqual(connect.call_count, 1)
        self.assertFalse(result.exception.uncertain)

    def test_attachment_download_retries_safe_reads(self):
        client = Client(REPOSITORY, "mock-token")
        with patch.object(
            client.opener, "open", side_effect=[URLError(TimeoutError()), self.response(b"image")]
        ) as opened:
            self.assertEqual(client.download_asset(client.base + "/attachments/id"), b"image")
            self.assertEqual(opened.call_count, 2)

    def test_connection_refusal_is_retryable_but_timeout_is_uncertain(self):
        client = Client(REPOSITORY, "mock-token")
        for reason, uncertain in [(ConnectionRefusedError("refused"), False), (TimeoutError("timed out"), True)]:
            with (
                patch.object(client.opener, "open", side_effect=URLError(reason)),
                self.assertRaises(RemoteError) as error,
            ):
                client.request("POST", "/issues", {"title": "test"})
            self.assertEqual(error.exception.uncertain, uncertain)

    def test_http_404_keeps_status_for_safe_deletion_reconciliation(self):
        client = Client(REPOSITORY, "mock-token")
        with patch.object(client.opener, "open", side_effect=HTTPError(REPOSITORY, 404, "missing", {}, None)):
            with self.assertRaises(RemoteError) as result:
                client.request("GET", "/issues/1")
        self.assertEqual(result.exception.http_status, 404)
        self.assertTrue(result.exception.permanent)
        self.assertFalse(client.auth_blocked)

    def test_shared_readonly_token_keeps_release_read_and_issue_permission_error(self):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"tag_name":"v1.5.0"}')

            def do_POST(self):
                self.send_response(403)
                self.end_headers()
                self.wfile.write(b'{"message":"sensitive token must not leak"}')

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            api_url = f"http://127.0.0.1:{server.server_port}"
            repository = "https://gitea.example.invalid/hugo/cageledger"
            client = Client(repository, "mock-readonly-token", api_url=api_url)
            with patch.multiple(
                system,
                CAGELEDGER_REPOSITORY_URL=repository,
                CAGELEDGER_GITEA_API_URL=api_url,
                CAGELEDGER_GITEA_TOKEN="mock-readonly-token",
            ):
                self.assertEqual(system.latest_remote_release()["version"], "v1.5.0")
            self.assertEqual(client.request("GET", "/releases/latest")["tag_name"], "v1.5.0")
            with self.assertRaises(RemoteError) as result:
                client.request("POST", "/issues", {"title": "test"})
            self.assertTrue(result.exception.permanent)
            self.assertTrue(client.auth_blocked)
            self.assertNotIn("sensitive", str(result.exception))
            self.assertNotIn("mock-readonly-token", str(result.exception))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_legacy_tailscale_url_keeps_repository_identity_and_checks_path(self):
        repository = "https://gitea.example.invalid/hugo/cageledger"
        api_origin = "http://100.64.0.2:3333"
        client = Client(repository, "mock-token", api_url=api_origin + "/hugo/cageledger.git/")
        self.assertEqual(client.repository, repository)
        self.assertEqual(client.api, api_origin + "/api/v1/repos/hugo/cageledger")
        with self.assertRaisesRegex(ValueError, "CAGELEDGER_REPOSITORY_URL"):
            Client(api_origin, "mock-token")
        with self.assertRaisesRegex(ValueError, "CAGELEDGER_GITEA_API_URL"):
            Client(repository, "mock-token", api_url=api_origin + "/hugo/other")

    def test_repository_identity_cannot_point_to_different_owner_or_name(self):
        repository = "http://100.64.0.2:3333/hugo/cageledger"
        for previous in ("https://gitea.example.invalid/hugo/other", "https://gitea.example.invalid/other/cageledger"):
            with (
                self.subTest(previous=previous),
                self.assertRaisesRegex(ValueError, "CAGELEDGER_FEEDBACK_REPOSITORY_ID"),
            ):
                Client(repository, "mock-token", repository_id=previous)

    def test_untrusted_attachment_urls_are_rejected_before_network(self):
        client = Client(REPOSITORY, "mock-token")
        for url in (
            "http://evil.test/attachments/id",
            "file:///etc/passwd",
            "http://127.0.0.1:7777/attachments/../secret",
            "http://127.0.0.1:7777/attachments/id?token=x",
        ):
            with self.subTest(url=url), self.assertRaises(RemoteError):
                client.download_asset(url)
