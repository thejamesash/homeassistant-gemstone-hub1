"""WebSocket commands behind the dashboard card.

Any signed-in user may use them: they are what the phone app offers everyone.
"""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .const import (
    ANIMATION_NAMES,
    DOMAIN,
    MY_PATTERNS_FOLDER,
    SIGNAL_SAVED_CHANGED,
    direction_options,
)
from .protocol import MAX_PATTERN_COLORS, Pattern
from .saved import MAX_NAME_LENGTH, SavedPatterns
from .storage import domain_data

_BYTE = vol.All(int, vol.Range(min=0, max=255))
_RGBW = vol.All([_BYTE], vol.Length(min=4, max=4))
_NAME = vol.All(str, vol.Strip, vol.Length(min=1, max=MAX_NAME_LENGTH))


@callback
def async_setup_websocket(hass: HomeAssistant) -> None:
    """Register the commands."""
    for command in (
        ws_library,
        ws_subscribe_saved,
        ws_favourite,
        ws_save_pattern,
        ws_delete_pattern,
    ):
        websocket_api.async_register_command(hass, command)


def _saved(hass: HomeAssistant) -> SavedPatterns | None:
    return domain_data(hass).saved


@callback
def _relabel(hass: HomeAssistant, saved: SavedPatterns) -> None:
    """Give every hub the library with the current own patterns."""
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        coordinator = entry.runtime_data
        coordinator.set_library(saved.merged_into(coordinator.library))


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/library"})
@callback
def ws_library(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Send every pattern as [folder, name, dp101], and the animations."""
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    patterns = (
        [
            [entry.folder, entry.name, entry.pattern.encode()]
            for entry in entries[0].runtime_data.library
            if entry.folder != MY_PATTERNS_FOLDER
        ]
        if entries
        else []
    )
    connection.send_result(
        msg["id"],
        {
            "patterns": patterns,
            "animations": [
                {"id": key, "name": name, "directions": direction_options(key)}
                for key, name in ANIMATION_NAMES.items()
            ],
            "my_folder": MY_PATTERNS_FOLDER,
            "max_colors": MAX_PATTERN_COLORS,
        },
    )


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/saved/subscribe"})
@callback
def ws_subscribe_saved(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Send the saved patterns now and on every change."""
    if (saved := _saved(hass)) is None:
        connection.send_error(msg["id"], "not_ready", "No hub is set up")
        return

    @callback
    def forward() -> None:
        connection.send_event(msg["id"], saved.as_dict())

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(
        hass, SIGNAL_SAVED_CHANGED, forward
    )
    connection.send_result(msg["id"])
    forward()


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/saved/favourite",
        vol.Required("folder"): str,
        vol.Required("name"): str,
        vol.Required("favourite"): bool,
    }
)
@callback
def ws_favourite(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Star or unstar a pattern."""
    if (saved := _saved(hass)) is None:
        connection.send_error(msg["id"], "not_ready", "No hub is set up")
        return
    saved.set_favourite(msg["folder"], msg["name"], msg["favourite"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/saved/pattern",
        vol.Required("name"): _NAME,
        vol.Required("colors"): vol.All(
            [_RGBW], vol.Length(min=1, max=MAX_PATTERN_COLORS)
        ),
        vol.Required("animation"): _BYTE,
        vol.Required("direction"): _BYTE,
        vol.Required("speed"): _BYTE,
        vol.Required("brightness"): _BYTE,
        vol.Optional("background", default=[0, 0, 0, 0]): _RGBW,
    }
)
@callback
def ws_save_pattern(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Save an own pattern."""
    if (saved := _saved(hass)) is None:
        connection.send_error(msg["id"], "not_ready", "No hub is set up")
        return
    try:
        pattern = Pattern.build(
            msg["colors"],
            msg["animation"],
            msg["direction"],
            msg["speed"],
            msg["brightness"],
            msg["background"],
        )
    except ValueError as err:
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, str(err))
        return
    saved.save_own(msg["name"], pattern)
    _relabel(hass, saved)
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/saved/delete",
        vol.Required("name"): str,
    }
)
@callback
def ws_delete_pattern(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Delete an own pattern."""
    if (saved := _saved(hass)) is None:
        connection.send_error(msg["id"], "not_ready", "No hub is set up")
        return
    saved.delete_own(msg["name"])
    _relabel(hass, saved)
    connection.send_result(msg["id"])
