"""Picks the provider from AI_PROVIDER (fake, ollama or groq); AI_FALLBACK_PROVIDER wraps it in a fallback."""

from collections.abc import Callable

from app.config import Settings
from app.providers.base import Provider
from app.providers.fake import FakeProvider
from app.providers.fallback import FallbackProvider
from app.providers.groq import GroqProvider
from app.providers.ollama import OllamaProvider


def _one(name: str, settings: Settings) -> Provider:
    if name == "groq":
        return GroqProvider(settings)
    if name == "ollama":
        return OllamaProvider(settings)
    return FakeProvider()


def make_provider(settings: Settings, on_fallback: Callable[[str, str, str], None] | None = None) -> Provider:
    """`on_fallback(from, to, reason)` is called each time the fallback takes over (the service counts it)."""
    main = _one(settings.ai_provider, settings)
    if settings.ai_fallback_provider == "none" or settings.ai_fallback_provider == settings.ai_provider:
        return main
    return FallbackProvider(main, _one(settings.ai_fallback_provider, settings), on_fallback=on_fallback)
