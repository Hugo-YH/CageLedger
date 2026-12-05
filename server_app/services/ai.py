"""Shared DeepSeek client used by domain-specific AI features.

Domain modules supply their own system prompt and payload normalization;
this module owns configuration, HTTP transport, error mapping and JSON output.
"""

import json
import re
import ssl
from collections.abc import Callable
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from http.client import HTTPException, IncompleteRead
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

from server_app.config import DEEPSEEK_API_KEY, DEEPSEEK_API_URL, DEEPSEEK_MODEL, DEEPSEEK_TIMEOUT_SECONDS
from server_app.runtime_logging import emit_event, log_operation

_CA_BUNDLE_CANDIDATES = (
    "/etc/ssl/cert.pem",
    "/opt/homebrew/etc/openssl@3/cert.pem",
    "/opt/homebrew/etc/openssl@1.1/cert.pem",
    "/Library/Frameworks/Python.framework/Versions/3.13/etc/openssl/cert.pem",
)
_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
_FINISH_REASONS = frozenset({"stop", "length", "content_filter", "tool_calls", "insufficient_system_resource"})
_USAGE_FIELDS = {
    "prompt_tokens": "promptTokens",
    "completion_tokens": "completionTokens",
    "total_tokens": "totalTokens",
    "prompt_cache_hit_tokens": "promptCacheHitTokens",
    "prompt_cache_miss_tokens": "promptCacheMissTokens",
}


class ModelResponseError(ValueError):
    """A provider failure with a stable category independent of its response body."""

    def __init__(self, message, *, code="model_provider_error", http_status=None, finish_reason=None, retry_after=None):
        super().__init__(message)
        self.code = code
        self.http_status = http_status
        self.finish_reason = finish_reason
        self.retry_after = retry_after


class TransientModelResponse(ModelResponseError):
    """The provider failed before delivering a usable response."""


class ModelProtocolError(ModelResponseError):
    """The requested JSON object was missing, truncated, or invalid."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def urlopen(request, *, timeout, context):
    # The configured endpoint must be the final URL; never forward credentials
    # to a redirect target (including same-origin redirect targets).
    return build_opener(_NoRedirect(), HTTPSHandler(context=context)).open(request, timeout=timeout)


def _read_bounded(response, check_active=None, *, strict_object=False):
    try:
        if check_active is None:
            data = response.read(_MAX_RESPONSE_BYTES + 1)
        else:
            data = bytearray()
            # HTTPResponse.read1 lets us check the turn between buffered reads.
            read = getattr(response, "read1", response.read)
            while len(data) <= _MAX_RESPONSE_BYTES:
                check_active()
                chunk = read(min(64 * 1024, _MAX_RESPONSE_BYTES + 1 - len(data)))
                if not chunk:
                    remaining = getattr(response, "length", None)
                    if isinstance(remaining, int) and remaining > 0:
                        raise IncompleteRead(bytes(data), remaining)
                    break
                data.extend(chunk)
            check_active()
    except IncompleteRead as exc:
        raise TransientModelResponse(
            "DeepSeek 的响应传输中断，请稍后重试。", code="model_connection_interrupted"
        ) from exc
    if len(data) > _MAX_RESPONSE_BYTES:
        if strict_object:
            raise ModelResponseError("DeepSeek 接口响应过大，请检查上游服务。", code="model_response_too_large")
        raise ValueError("DeepSeek 接口响应过大，请检查上游服务。")
    return data


def _safe_error_detail(detail):
    # Scrub before truncation so a secret cannot be exposed as a prefix.
    for secret in (DEEPSEEK_API_URL, DEEPSEEK_API_KEY):
        if secret:
            escaped = json.dumps(secret, ensure_ascii=True)[1:-1]
            for variant in (secret, escaped, escaped.replace("/", "\\/")):
                detail = detail.replace(variant, "[已隐藏]")
    return re.sub(r"\bBearer\s+[^\s\"']+", "Bearer [已隐藏]", detail, flags=re.IGNORECASE)[:300]


def _ssl_context():
    for path in _CA_BUNDLE_CANDIDATES:
        try:
            return ssl.create_default_context(cafile=path)
        except (OSError, ssl.SSLError):
            continue
    return ssl.create_default_context()


def _retry_after(headers):
    raw = headers.get("Retry-After") if headers else None
    if not isinstance(raw, str) or len(raw) > 128:
        return None
    raw = raw.strip()
    if len(raw) <= 15 and raw.isascii() and raw.isdecimal():
        return float(raw)
    try:
        retry_at = parsedate_to_datetime(raw)
        if retry_at.tzinfo is None:
            retry_at = retry_at.replace(tzinfo=UTC)
        return max(0.0, (retry_at - datetime.now(UTC)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return None


def _assistant_http_error(response):
    status = response.code
    message = f"AI 查询接口返回 HTTP {status}，请稍后重试。"
    if status == 429:
        return TransientModelResponse(
            message, code="model_rate_limited", http_status=status, retry_after=_retry_after(response.headers)
        )
    if status in (408, 500, 502, 503, 504):
        code = "model_timeout" if status in (408, 504) else "model_upstream_unavailable"
        return TransientModelResponse(
            message, code=code, http_status=status, retry_after=_retry_after(response.headers)
        )
    code = "model_configuration" if status in (401, 403, 404) or 300 <= status < 400 else "model_request_rejected"
    return ModelResponseError(message, code=code, http_status=status)


def _model_timeout():
    return TransientModelResponse("连接 DeepSeek 超时", code="model_timeout")


def _protocol_error(message, code, strict_object, *, finish_reason=None):
    if strict_object:
        return ModelProtocolError(message, code=code, finish_reason=finish_reason)
    return ValueError(message)


def _unique_json_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate JSON field")
    return fields


def _invalid_json_constant(_constant):
    raise ValueError("invalid JSON constant")


def _decode_completion(response_body, *, strict_object):
    invalid = "DeepSeek 接口返回的响应无效，请稍后重试。"
    if not isinstance(response_body, dict):
        raise _protocol_error(invalid, "model_invalid_response", strict_object)
    choices = response_body.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise _protocol_error(invalid, "model_invalid_response", strict_object)
    choice = choices[0]
    usage = response_body.get("usage")
    if not isinstance(usage, dict):
        usage = {}
    finish_reason = None
    if strict_object:
        reason = choice.get("finish_reason")
        finish_reason = reason if isinstance(reason, str) and reason in _FINISH_REASONS else None
        if reason is not None and finish_reason is None:
            finish_reason = "other"
        emit_event(
            "assistant_provider_response",
            finishReason=finish_reason,
            **{
                label: usage[key]
                for key, label in _USAGE_FIELDS.items()
                if type(usage.get(key)) is int and usage[key] >= 0
            },
        )
        if finish_reason == "length":
            raise ModelProtocolError(
                "模型输出已达到长度上限。", code="model_truncated_response", finish_reason=finish_reason
            )
        if finish_reason == "insufficient_system_resource":
            raise TransientModelResponse(
                "模型服务资源暂时不足。", code="model_upstream_unavailable", finish_reason=finish_reason
            )
        if finish_reason not in (None, "stop"):
            code = "model_filtered_response" if finish_reason == "content_filter" else "model_unexpected_finish"
            raise ModelResponseError("模型未完成本次查询计划。", code=code, finish_reason=finish_reason)
    message = choice.get("message")
    if not isinstance(message, dict):
        raise _protocol_error(invalid, "model_invalid_response", strict_object, finish_reason=finish_reason)
    content = message.get("content")
    if strict_object and (content is None or isinstance(content, str) and not content.strip()):
        raise ModelProtocolError("模型返回空内容。", code="model_empty_response", finish_reason=finish_reason)
    if not isinstance(content, str):
        raise _protocol_error(invalid, "model_invalid_response", strict_object, finish_reason=finish_reason)
    try:
        options = (
            {"parse_constant": _invalid_json_constant, "object_pairs_hook": _unique_json_fields}
            if strict_object
            else {}
        )
        payload = json.loads(content, **options)
    except (ValueError, RecursionError) as exc:
        raise _protocol_error(
            "DeepSeek 未返回有效 JSON，请重试。", "model_invalid_json", strict_object, finish_reason=finish_reason
        ) from exc
    if strict_object and (not isinstance(payload, dict) or not payload):
        code = "model_empty_response" if isinstance(payload, dict) else "model_invalid_object"
        raise ModelProtocolError("模型未返回有效的查询计划对象。", code=code, finish_reason=finish_reason)
    return payload if isinstance(payload, dict) else {}, usage


@log_operation("ai_request", component="ai")
def deepseek_chat_json(
    system_prompt: str,
    user_prompt: str,
    *,
    image_urls: list[str] | None = None,
    model: str | None = None,
    sensitive_input: bool = False,
    max_tokens: int | None = None,
    fast_json: bool = False,
    strict_object: bool = False,
    timeout: float | None = None,
    check_active: Callable[[], float] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Send a chat request and return the parsed JSON object and token usage."""
    if not DEEPSEEK_API_KEY:
        if strict_object:
            raise ModelResponseError("未配置 DeepSeek 模型接口。", code="model_configuration")
        raise ValueError("未配置 DEEPSEEK_API_KEY，无法使用 AI 识别。")
    selected_model = model or DEEPSEEK_MODEL
    payload = {
        "model": selected_model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    endpoint = urlsplit(DEEPSEEK_API_URL)
    official = endpoint.scheme == "https" and endpoint.hostname == "api.deepseek.com"
    if official and (selected_model == "deepseek-flash" or (fast_json and selected_model == "deepseek-v4-pro")):
        payload["thinking"] = {"type": "disabled"}
    if max_tokens is not None:
        payload["max_tokens"] = max_tokens
    if image_urls:
        payload["messages"][1]["content"] = [
            {"type": "text", "text": user_prompt},
            *[{"type": "image_url", "image_url": {"url": url, "detail": "original"}} for url in image_urls],
        ]
        payload.update({"thinking": {"type": "disabled"}, "max_tokens": 8192})
    body = json.dumps(
        payload,
        ensure_ascii=False,
    ).encode("utf-8")
    request = Request(
        DEEPSEEK_API_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {DEEPSEEK_API_KEY}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        context = _ssl_context()
        request_timeout = timeout if timeout is not None else DEEPSEEK_TIMEOUT_SECONDS
        if check_active is not None:
            request_timeout = min(request_timeout, check_active())
        with urlopen(request, timeout=request_timeout, context=context) as response:
            body = _read_bounded(response, check_active, strict_object=strict_object)
    except HTTPError as exc:
        with exc:
            if strict_object:
                raise _assistant_http_error(exc) from exc
            if 300 <= exc.code < 400:
                raise ValueError("DeepSeek 接口地址发生重定向，请将配置改为最终地址。") from exc
            if image_urls:
                # Provider errors may echo input; do not expose screenshots or their text.
                raise ValueError(f"图片识别接口返回 HTTP {exc.code}，请核对图片识别模型配置或稍后重试。") from exc
            if sensitive_input:
                if exc.code in (502, 503, 504):
                    raise TransientModelResponse(f"AI 查询接口返回 HTTP {exc.code}，请稍后重试。") from exc
                raise ValueError(f"AI 查询接口返回 HTTP {exc.code}，请稍后重试。") from exc
            detail = _safe_error_detail(_read_bounded(exc).decode("utf-8", errors="replace"))
            raise ValueError(f"DeepSeek 接口返回错误：HTTP {exc.code} {detail}") from exc
    except URLError as exc:
        if strict_object:
            if isinstance(exc.reason, TimeoutError):
                raise _model_timeout() from exc
            if isinstance(exc.reason, ssl.SSLCertVerificationError) or not isinstance(exc.reason, OSError):
                raise ModelResponseError("无法连接 DeepSeek，请检查接口配置。", code="model_configuration") from exc
            raise TransientModelResponse("无法连接 DeepSeek，请稍后重试。", code="model_connection_failed") from exc
        raise ValueError("无法连接 DeepSeek，请检查接口配置或稍后重试。") from exc
    except TimeoutError as exc:
        if strict_object:
            raise _model_timeout() from exc
        raise ValueError("连接 DeepSeek 超时") from exc
    except (ConnectionError, HTTPException) as exc:
        if strict_object:
            raise TransientModelResponse("DeepSeek 的响应传输中断。", code="model_connection_interrupted") from exc
        raise
    try:
        response_body = json.loads(body.decode("utf-8"))
    except (ValueError, RecursionError) as exc:
        raise _protocol_error(
            "DeepSeek 接口返回的响应无效，请稍后重试。", "model_invalid_response", strict_object
        ) from exc
    return _decode_completion(response_body, strict_object=strict_object)
