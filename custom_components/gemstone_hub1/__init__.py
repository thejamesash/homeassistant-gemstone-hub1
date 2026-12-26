"""The Gemstone Lights Hub1 integration (first-generation hub, local Tuya)."""

from __future__ import annotations

from homeassistant.const import CONF_HOST, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import CONF_DEVICE_ID, CONF_LOCAL_KEY, DOMAIN
from .coordinator import GemstoneConfigEntry, GemstoneHub1Coordinator
from .hub import GemstoneHub1Client
from .saved import SavedPatterns
from .services import async_setup_services
from .storage import domain_data, library_dir, load_library
from .websocket import async_setup_websocket

PLATFORMS: list[Platform] = [
    Platform.BUTTON,
    Platform.LIGHT,
    Platform.NUMBER,
    Platform.SELECT,
]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

__all__ = ["GemstoneConfigEntry"]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the integration's actions once, for every hub."""
    async_setup_services(hass)
    async_setup_websocket(hass)
    saved = SavedPatterns(hass)
    await saved.async_load()
    domain_data(hass).saved = saved
    if "frontend" in hass.config.components:
        # Imported here: the card is optional, and so is the frontend.
        from .card import async_setup_card  # noqa: PLC0415

        await async_setup_card(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: GemstoneConfigEntry) -> bool:
    """Set up one hub from a config entry."""
    # Bundled patterns, then downloaded packs, then the user's own file.
    library, downloaded = await hass.async_add_executor_job(
        load_library, library_dir(hass)
    )
    data = domain_data(hass)
    if data.saved is not None:
        library = data.saved.merged_into(library)
    if downloaded is not None and (
        data.downloaded is None or data.downloaded.fetched_at != downloaded.fetched_at
    ):
        data.downloaded = downloaded
    client = GemstoneHub1Client(
        hass,
        entry.data[CONF_HOST],
        entry.data[CONF_DEVICE_ID],
        entry.data[CONF_LOCAL_KEY],
    )
    coordinator = GemstoneHub1Coordinator(hass, entry, client, library)
    await coordinator.async_config_entry_first_refresh()
    coordinator.async_restore_playing()
    entry.runtime_data = coordinator
    client.start_listening(coordinator.async_handle_announcement)
    entry.async_on_unload(client.async_stop_listening)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_remove_entry(hass: HomeAssistant, entry: GemstoneConfigEntry) -> None:
    """Forget what a removed hub was showing."""
    if (saved := domain_data(hass).saved) is not None:
        saved.remember_playing(entry.entry_id, None)


async def async_unload_entry(hass: HomeAssistant, entry: GemstoneConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
