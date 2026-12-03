"""Choose an assistant model and account for every transport attempt in the current turn."""

import json
import re
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from functools import wraps
from time import monotonic
from urllib.parse import urlsplit

from server_app import config
from server_app.runtime_logging import emit_event
from server_app.services.ai import TransientModelResponse

from .capabilities import CAPABILITIES

MAX_MODEL_CALLS = 3
_JOIN = re.compile(r"对照|比对|关联|核对|匹配|比较|对比|相差|差(?:额|异)|对应|以及|同时|分别|然后|再查|并查|[和与跟]")
_CROSS_SOURCE = re.compile(r"跨(?:业务|模块|来源)|多个来源|两个来源")
# Room, facility and staff fields can be dimensions of a single source.
_DIMENSIONS = frozenset({"房间", "房号", "饲养间", "伦理", "部门", "设施", "负责人", "账号", "启用", "停用"})


@dataclass
class _Turn:
    calls: int = 0
    used_pro: bool = False
    repairing: bool = False
    transport_retried: bool = False


_CURRENT = ContextVar("_assistant_model_turn", default=None)


class ModelBudgetExceeded(ValueError):
    """The caller must complete with available local evidence or an incomplete answer."""


def _model_name(advanced):
    if advanced:
        if config.DEEPSEEK_ASSISTANT_PRO_MODEL:
            return config.DEEPSEEK_ASSISTANT_PRO_MODEL
        endpoint = urlsplit(config.DEEPSEEK_API_URL)
        if endpoint.scheme == "https" and endpoint.hostname == "api.deepseek.com":
            return "deepseek-v4-pro"
    return config.DEEPSEEK_MODEL


def _cross_source(prompt):
    catalog = prompt.get("catalog", {})
    groups = catalog.get("capabilities", [])
    executed = prompt.get("executed", {}).get("queries", [])
    if executed:
        sources = {query["dataset"] for query in executed}
        return sum(not sources.isdisjoint(group["datasets"]) for group in groups) > 1

    # The shortlist can contain inherited topics or a room used as a grouping
    # dimension. Look for an actual comparison, relation or multistep question.
    question = prompt.get("question", "")
    selected = set(catalog.get("selectedCapabilities", ()))
    if len(selected) < 2:
        return False
    if _CROSS_SOURCE.search(question):
        return True
    if not _JOIN.search(question):
        return False
    return (
        sum(
            group.id in selected and any(term not in _DIMENSIONS and term in question for term in group.vocabulary)
            for group in CAPABILITIES
        )
        > 1
    )


def note_model_repair(_reason):
    """Subsequent model work on a corrected plan uses the configured advanced route."""
    if (turn := _CURRENT.get()) is not None:
        turn.repairing = True


def track_model_turn(ask):
    @wraps(ask)
    def tracked(*args, **kwargs):
        turn = _Turn()
        token = _CURRENT.set(turn)
        started = monotonic()
        status = "error"
        try:
            answer = ask(*args, **kwargs)
            status = (
                "clarification"
                if answer.get("clarification")
                else answer.get("evidence", {}).get("completeness", "complete")
            )
            return answer
        finally:
            _CURRENT.reset(token)
            emit_event(
                "assistant_turn",
                component="assistant",
                source=("pro" if turn.used_pro else "flash") if turn.calls else "local",
                count=turn.calls,
                status=status,
                durationMs=round((monotonic() - started) * 1000, 1),
            )

    return tracked


@contextmanager
def model_call(prompt, *, smart):
    """Reserve the call before I/O so transport failures also consume the budget."""
    turn = _CURRENT.get() or _Turn()
    if turn.calls >= MAX_MODEL_CALLS:
        raise ModelBudgetExceeded("本轮已达到模型调用上限")
    reviewing = "executed" in prompt
    advanced = smart and (
        turn.repairing or _cross_source(prompt) or bool(prompt.get("contextScope", {}).get("repairReason"))
    )
    model = _model_name(advanced)
    use_pro = model == "deepseek-v4-pro" or (advanced and model != config.DEEPSEEK_MODEL)
    turn.used_pro |= use_pro
    turn.calls += 1
    started = monotonic()
    status = "error"
    try:
        yield model
        status = "ok"
    finally:
        emit_event(
            "assistant_model_call",
            component="assistant",
            source="pro" if use_pro else "flash",
            # Compatible gateways can use private deployment names; only public model IDs are logged.
            operation=model if model in {"deepseek-flash", "deepseek-v4-pro"} else "configured_model",
            stage="review" if reviewing else "plan",
            count=turn.calls,
            status=status,
            durationMs=round((monotonic() - started) * 1000, 1),
        )


def request_model_json(transport, system, prompt, *, smart):
    """Retry only a transient upstream response, once across planning and review."""
    payload = json.dumps(prompt, ensure_ascii=False, separators=(",", ":"))
    turn = _CURRENT.get()
    while True:
        try:
            with model_call(prompt, smart=smart) as model:
                plan, _usage = transport(
                    system, payload, model=model, sensitive_input=True, max_tokens=4096, fast_json=smart
                )
            return plan
        except TransientModelResponse:
            if not smart or turn is None or turn.transport_retried or turn.calls >= MAX_MODEL_CALLS:
                raise
            turn.transport_retried = True
            emit_event("assistant_transport_retry", component="assistant", count=turn.calls)
