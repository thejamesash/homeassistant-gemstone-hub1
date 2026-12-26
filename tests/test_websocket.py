"""Tests for the commands behind the dashboard card."""

from __future__ import annotations

from typing import Any

import pytest

pytest.importorskip("pytest_homeassistant_custom_component")

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from .conftest import FakeHub

LIGHT = "light.backyard"
MINE = {
    "name": " Flames ",
    "colors": [[255, 0, 0, 0], [0, 0, 255, 0]],
    "animation": 3,
    "direction": 1,
    "speed": 200,
    "brightness": 180,
}


async def _ask(client: Any, command: str, **data: Any) -> dict[str, Any]:
    await client.send_json_auto_id({"type": f"gemstone_hub1/{command}", **data})
    return await client.receive_json()


async def test_library(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client: Any
) -> None:
    """The whole library and the animations are sent."""
    reply = await _ask(await hass_ws_client(hass), "library")
    result = reply["result"]
    assert len(result["patterns"]) == 1389
    assert all(len(row) == 3 for row in result["patterns"])
    chase = result["animations"][3]
    assert chase["name"] == "Chase"
    assert len(chase["directions"]) == 5


async def test_saved_patterns(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    fake_hub: FakeHub,
    hass_ws_client: Any,
) -> None:
    """Favourites, recent and own patterns are kept and pushed to the card."""
    client = await hass_ws_client(hass)
    assert (await _ask(client, "saved/subscribe"))["success"]
    assert (await client.receive_json())["event"] == {
        "favourites": [],
        "recent": [],
        "own": {},
    }
    other = await hass_ws_client(hass)
    star = {"folder": "Christmas-1", "name": "Vintage"}
    assert (await _ask(other, "saved/favourite", **star, favourite=True))["success"]
    event = (await client.receive_json())["event"]
    assert event["favourites"] == [["Christmas-1", "Vintage"]]

    assert (await _ask(other, "saved/pattern", **MINE))["success"]
    assert list((await client.receive_json())["event"]["own"]) == ["Flames"]

    # Played with another speed, it still goes by its name.
    await hass.services.async_call(
        "gemstone_hub1",
        "play_pattern",
        {
            "entity_id": LIGHT,
            "colors": MINE["colors"],
            "animation": 3,
            "direction": 1,
            "speed": 50,
        },
        blocking=True,
    )
    state = hass.states.get(LIGHT)
    assert state.attributes["pattern"] == "My patterns / Flames"
    assert state.attributes["pattern_background"] == [0, 0, 0, 0]
    event = (await client.receive_json())["event"]
    assert event["recent"] == [["My patterns", "Flames"]]

    assert (await _ask(other, "saved/delete", name="Flames"))["success"]
    event = (await client.receive_json())["event"]
    assert event["own"] == {}
    assert event["recent"] == []


async def test_invalid_own_pattern(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client: Any
) -> None:
    """Bad input is refused."""
    client = await hass_ws_client(hass)
    assert not (await _ask(client, "saved/pattern", **{**MINE, "colors": []}))[
        "success"
    ]
    assert not (await _ask(client, "saved/pattern", **{**MINE, "name": "  "}))[
        "success"
    ]
