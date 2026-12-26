"""
app/infrastructure/gemini_client.py

Google Gemini client (google-genai SDK), created on first use.
"""

from functools import lru_cache

from google import genai
from google.genai import errors, types

from app.config import settings

REQUEST_TIMEOUT_MS = 150_000  # long quizzes are slow; Nginx gives up at 180 s


@lru_cache(maxsize=1)
def get_gemini_client() -> genai.Client:
    return genai.Client(
        api_key=settings.GEMINI_API_KEY,
        http_options=types.HttpOptions(
            timeout=REQUEST_TIMEOUT_MS,
            # "Model is experiencing high demand" (503) is common and clears in seconds.
            # 429 is left out: a used-up quota doesn't come back that fast.
            retry_options=types.HttpRetryOptions(
                attempts=4, initial_delay=1, http_status_codes=[500, 502, 503, 504]
            ),
        ),
    )


@lru_cache(maxsize=1)
def get_chat_client() -> genai.Client:
    """For live answers: no retries, because llm_router switches to another model instead."""
    return genai.Client(
        api_key=settings.GEMINI_API_KEY,
        http_options=types.HttpOptions(
            timeout=60_000, retry_options=types.HttpRetryOptions(attempts=1)
        ),
    )


def is_quota_error(exc: BaseException) -> bool:
    """True when Gemini rejected the call because a usage limit was reached (HTTP 429)."""
    return isinstance(exc, errors.APIError) and exc.code == 429
