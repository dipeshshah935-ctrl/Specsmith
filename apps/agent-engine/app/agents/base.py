import json
import random
import time
from typing import Any, Callable, Dict, Optional, Type, TypeVar
from pydantic import BaseModel, ValidationError
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_google_genai import ChatGoogleGenerativeAI
from app.config import EngineSettings

T = TypeVar("T", bound=BaseModel)

TRANSIENT_ERROR_TOKENS = (
    "429",
    "503",
    "resource exhausted",
    "resource_exhausted",
    "rate limit",
    "too many requests",
    "service unavailable",
    "overloaded",
)


def _is_transient_error(exc: Exception) -> bool:
    """Return True if the exception represents a transient 429/503 rate-limit or availability error."""
    status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if status in (429, 503):
        return True

    if type(exc).__name__ in {"ResourceExhausted", "ServiceUnavailable", "TooManyRequests"}:
        return True

    msg = str(exc).lower()
    return any(token in msg for token in TRANSIENT_ERROR_TOKENS)


def _invoke_with_backoff(structured_llm: Any, messages: list) -> Any:
    """Invoke the structured LLM with up to 3 exponential-backoff + jitter retries on 429/503."""
    max_retries = 3
    for attempt in range(max_retries + 1):
        try:
            return structured_llm.invoke(messages)
        except Exception as exc:
            if _is_transient_error(exc) and attempt < max_retries:
                delay = (2 ** attempt) + random.uniform(0.0, 0.5)
                time.sleep(delay)
                continue
            raise


def invoke_structured_agent(
    schema_cls: Type[T],
    system_prompt: str,
    user_payload: Dict[str, Any],
    mock_builder: Callable[[Dict[str, Any]], T],
    settings: Optional[EngineSettings] = None,
) -> T:
    """Invoke an agent with structured output enforcement or deterministic mock generation.

    Zero import-time side effects: EngineSettings is only instantiated inside the function
    when not explicitly provided.
    """
    if settings is None:
        settings = EngineSettings()

    if settings.USE_MOCK_LLM:
        raw_mock = mock_builder(user_payload)
        dumped = raw_mock.model_dump() if isinstance(raw_mock, BaseModel) else raw_mock
        return schema_cls.model_validate(dumped)

    # Live LLM execution with ChatGoogleGenerativeAI
    llm = ChatGoogleGenerativeAI(
        model=settings.GEMINI_MODEL,
        google_api_key=settings.GEMINI_API_KEY,
        temperature=0.1,
    )
    structured_llm = llm.with_structured_output(schema_cls)
    messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=json.dumps(user_payload, indent=2, default=str)),
    ]

    # Up to 1 self-healing retry on ValidationError, ValueError, or parser Exception
    attempt_messages = list(messages)
    for validation_attempt in range(2):
        try:
            result = _invoke_with_backoff(structured_llm, attempt_messages)
            if result is None:
                raise ValueError(
                    f"Structured output model returned None for {schema_cls.__name__}"
                )

            dumped_result = (
                result.model_dump() if isinstance(result, BaseModel) else result
            )
            return schema_cls.model_validate(dumped_result)
        except (ValidationError, ValueError, Exception) as err:
            if _is_transient_error(err) or validation_attempt == 1:
                raise
            attempt_messages.append(
                HumanMessage(
                    content=(
                        f"Your previous output failed schema/parser validation: {err}. "
                        "Fix it and return valid JSON matching the schema."
                    )
                )
            )

    raise ValueError(f"Structured output invocation failed for {schema_cls.__name__}")
