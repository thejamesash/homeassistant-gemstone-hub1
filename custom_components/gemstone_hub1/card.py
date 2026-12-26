"""Serve the dashboard card and load it on every dashboard."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant
from homeassistant.loader import async_get_integration

from .const import DOMAIN

CARD_URL = f"/{DOMAIN}/gemstone-lights-card.js"
_CARD_FILE = Path(__file__).parent / "frontend" / "gemstone-lights-card.js"


async def async_setup_card(hass: HomeAssistant) -> None:
    """Register the card's file. The version in its address avoids stale caches."""
    integration = await async_get_integration(hass, DOMAIN)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(_CARD_FILE), False)]
    )
    add_extra_js_url(hass, f"{CARD_URL}?v={integration.version}")
