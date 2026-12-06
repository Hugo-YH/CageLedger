"""Model admission and user-facing errors for planning requests."""

from .model_routing import request_model_json

_MODEL_ERRORS = {
    "model_call_budget": "本轮已用完模型调用次数，可以缩小查询范围后重试。",
    "model_deadline": "本轮模型查询已超时，请重试。",
    "model_timeout": "模型响应超时，请重试。",
    "model_rate_limited": "模型当前请求较多，请稍后重试。",
    "model_configuration": "模型连接配置不可用，请联系管理员。",
    "model_truncated_response": "模型未能完整返回查询方案，可以先查询一个指标。",
}


class AssistantModelError(RuntimeError):
    """The configured model could not produce a readable query plan."""

    def __init__(self, message="", *, code="assistant_model_error"):
        super().__init__(message)
        self.code = code


class AssistantUnavailable(AssistantModelError):
    """Natural-language planning is unavailable or busy."""


def call_planning_model(system, prompt, *, api_key, slots, transport, smart):
    if not api_key:
        raise AssistantUnavailable("尚未配置 DeepSeek，暂时无法解析自然语言问题", code="model_configuration")
    if not slots.acquire(blocking=False):
        raise AssistantUnavailable("助手当前繁忙，请稍后重试", code="model_busy")
    try:
        return request_model_json(transport, system, prompt, smart=smart)
    except (ValueError, OSError) as exc:
        code = getattr(exc, "code", "assistant_model_error")
        error = AssistantUnavailable if code in {"model_configuration", "model_rate_limited"} else AssistantModelError
        raise error(_MODEL_ERRORS.get(code, "暂时无法从模型取得查询，请稍后重试"), code=code) from exc
    finally:
        slots.release()
