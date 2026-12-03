import io
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPResponse, IncompleteRead
from threading import Barrier
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query import model_routing as routing
from server_app.services import ai


class AssistantModelRoutingTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch.multiple(
                routing.config,
                DEEPSEEK_API_URL="https://api.deepseek.com/chat/completions",
                DEEPSEEK_MODEL="deepseek-flash",
                DEEPSEEK_ASSISTANT_PRO_MODEL="",
            )
        )
        self.events = self.enterContext(patch.object(routing, "emit_event"))

    def test_cross_source_and_dimensions_use_distinct_routes(self):
        catalog = {
            "selectedCapabilities": ["feeding", "service", "housing"],
            "capabilities": [
                {"id": "feeding", "datasets": ["feeding_fee_monthly"]},
                {"id": "service", "datasets": ["technical_service_sheets"]},
            ],
        }
        for text, expected in (
            ("分房间比较两个设施的技术服务费", "deepseek-flash"),
            ("对照饲养费和技术服务费的金额", "deepseek-v4-pro"),
            ("按房间查应缴饲养费", "deepseek-flash"),
        ):
            with (
                self.subTest(text=text),
                routing.model_call({"catalog": catalog, "question": text}, smart=True) as model,
            ):
                self.assertEqual(model, expected)
        executed = {"queries": [{"dataset": "technical_service_sheets"}, {"dataset": "feeding_fee_monthly"}]}
        with routing.model_call({"catalog": catalog, "executed": executed}, smart=True) as model:
            self.assertEqual(model, "deepseek-v4-pro")

    def test_compatible_custom_gateway_uses_only_configured_names(self):
        with (
            patch.object(routing.config, "DEEPSEEK_API_URL", "https://gateway.example.test/v1/chat/completions"),
            patch.object(routing.config, "DEEPSEEK_MODEL", "text-v1"),
        ):
            prompt = {"contextScope": {"repairReason": "source"}}
            with routing.model_call(prompt, smart=True) as model:
                self.assertEqual(model, "text-v1")
            with patch.object(routing.config, "DEEPSEEK_ASSISTANT_PRO_MODEL", "advanced-v2"):
                with routing.model_call(prompt, smart=True) as model:
                    self.assertEqual(model, "advanced-v2")
                with routing.model_call(prompt, smart=False) as model:
                    self.assertEqual(model, "text-v1")

    def test_failed_calls_charge_budget_and_review_after_repair_uses_pro(self):
        @routing.track_model_turn
        def ask():
            with self.assertRaises(OSError), routing.model_call({"question": "sensitive-question"}, smart=True):
                raise OSError("sensitive-transport-message")
            routing.note_model_repair("source")
            for prompt in ({}, {"executed": {"queries": []}}):
                with routing.model_call(prompt, smart=True) as model:
                    self.assertEqual(model, "deepseek-v4-pro")
            with self.assertRaises(routing.ModelBudgetExceeded), routing.model_call({}, smart=True):
                self.fail("a fourth request reached transport")
            return {"evidence": {"completeness": "partial"}}

        ask()
        events = self.events.call_args_list
        self.assertEqual([event.kwargs["status"] for event in events], ["error", "ok", "ok", "partial"])
        self.assertEqual([event.kwargs["source"] for event in events], ["flash", "pro", "pro", "pro"])
        self.assertEqual(events[-1].kwargs["count"], 3)
        self.assertNotIn("sensitive", str(events))

    def test_local_and_parallel_requests_have_independent_budgets(self):
        barrier = Barrier(2)

        @routing.track_model_turn
        def ask(remote):
            if remote:
                for _ in range(3):
                    with routing.model_call({}, smart=True):
                        barrier.wait(timeout=5)
            return {}

        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(ask, (True, True)))
        ask(False)
        turns = [args.kwargs for args in self.events.call_args_list if args.args[0] == "assistant_turn"]
        self.assertEqual(
            [(turn["source"], turn["count"]) for turn in turns], [("flash", 3), ("flash", 3), ("local", 0)]
        )

    def test_truncated_chunk_and_gateway_errors_retry_without_exposing_body(self):
        response = HTTPResponse(
            Mock(
                makefile=Mock(
                    return_value=io.BytesIO(
                        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nFF\r\nsensitive-body"
                    )
                )
            )
        )
        response.begin()
        success = json.dumps({"choices": [{"message": {"content": '{"ok":true}'}}]}).encode()

        def http_error(status):
            return HTTPError("https://example.test", status, "gateway", {}, io.BytesIO(b"sensitive-body"))

        @routing.track_model_turn
        def ask():
            return conversation._call_model("rules", {})

        self.enterContext(patch.object(conversation, "DEEPSEEK_API_KEY", "test"))
        self.enterContext(patch.object(ai, "DEEPSEEK_API_KEY", "test"))
        for first in (response, http_error(502), http_error(503), http_error(504)):
            with (
                self.subTest(kind=type(first).__name__, status=getattr(first, "status", None)),
                patch.object(conversation, "ASSISTANT_SMART_QUERY", True),
                patch.object(ai, "urlopen", side_effect=[first, io.BytesIO(success)]) as send,
            ):
                self.assertEqual(ask(), {"ok": True})
                self.assertEqual(send.call_count, 2)
                self.assertEqual(self.events.call_args.kwargs["count"], 2)
        for smart, status in ((True, 400), (False, 502), (True, 429)):
            with (
                self.subTest(smart=smart, status=status),
                patch.object(conversation, "ASSISTANT_SMART_QUERY", smart),
                patch.object(ai, "urlopen", side_effect=http_error(status)) as send,
                self.assertRaises(conversation.AssistantModelError) as error,
            ):
                ask()
            self.assertEqual(send.call_count, 1)
            self.assertNotIn("sensitive", str(error.exception.__cause__))
        self.assertNotIn("sensitive", str(self.events.call_args_list))

    def test_transient_failure_has_a_safe_message_and_retains_its_cause(self):
        error = IncompleteRead(b"private unfinished response")
        with self.assertRaises(ai.TransientModelResponse) as caught:
            ai._read_bounded(Mock(read=Mock(side_effect=error)))
        self.assertIs(caught.exception.__cause__, error)
        self.assertNotIn("private", str(caught.exception))

    def test_transient_retry_is_shared_and_refused_after_budget_is_spent(self):
        success = ({"ok": True}, {})
        failure = ai.TransientModelResponse("truncated")
        for responses in ((failure, success, failure), (success, success, failure)):
            with self.subTest(responses=responses):
                send = Mock(side_effect=responses)

                @routing.track_model_turn
                def ask(transport):
                    for _ in range(3):
                        routing.request_model_json(transport, "rules", {}, smart=True)
                    self.fail("transport failure was discarded")

                with self.assertRaises(ai.TransientModelResponse):
                    ask(send)
                self.assertEqual(send.call_count, 3)
                self.assertEqual(self.events.call_args.kwargs["count"], 3)


if __name__ == "__main__":
    unittest.main()
