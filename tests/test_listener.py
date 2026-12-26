"""Tests for following changes the hub announces."""

from __future__ import annotations

import queue
import threading
from typing import Any
from unittest.mock import patch

import pytest

pytest.importorskip("pytest_homeassistant_custom_component")

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.gemstone_hub1.library import PatternLibrary
from custom_components.gemstone_hub1.listener import HubListener
from custom_components.gemstone_hub1.protocol import Pattern, encode_live_color
from custom_components.gemstone_hub1.saved import SavedPatterns
from custom_components.gemstone_hub1.storage import domain_data

from .conftest import FakeHub

LIGHT = "light.backyard"
VINTAGE = PatternLibrary.load().get("Christmas-1", "Vintage")
assert VINTAGE is not None


async def test_app_pattern_is_followed(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """A library pattern started elsewhere shows with its name and colours."""
    fake_hub.announce({20: True, 101: VINTAGE.pattern.encode()})
    await hass.async_block_till_done()
    state = hass.states.get(LIGHT)
    assert state.state == "on"
    assert state.attributes["pattern"] == VINTAGE.label
    assert state.attributes["pattern_colors"] == [
        list(color) for color in VINTAGE.pattern.colors
    ]
    assert fake_hub.writes == []


async def test_newer_app_marker(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """Bytes captured from app 14.1.93, which writes 0x00 at offset 11."""
    fake_hub.announce({101: "AwAAAAAAAAAA5v8ABwAAAP8AAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAA="})
    await hass.async_block_till_done()
    attributes = hass.states.get(LIGHT).attributes
    assert attributes["pattern"] == "Architectural-WW / 2 ON 5 OFF WARM"


async def test_changed_speed_keeps_the_name(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """The app's sliders do not turn a library pattern into an unknown one."""
    known = VINTAGE.pattern
    slower = Pattern(known.colors, known.animation, known.direction, 20, 90)
    fake_hub.announce({101: slower.encode()})
    await hass.async_block_till_done()
    attributes = hass.states.get(LIGHT).attributes
    assert attributes["pattern"] == VINTAGE.label
    assert attributes["speed"] == 20
    assert attributes["brightness"] == 90


async def test_app_colour_is_followed(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """A colour from the app's wheel shows as a live colour."""
    fake_hub.announce({101: encode_live_color((0, 0, 128, 0))})
    await hass.async_block_till_done()
    attributes = hass.states.get(LIGHT).attributes
    assert attributes["color_mode"] == "rgbw"
    assert attributes["rgbw_color"] == (0, 0, 255, 0)
    assert attributes["brightness"] == 128


async def test_power_and_junk(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """Power is followed; an unreadable DP 101 changes nothing."""
    fake_hub.announce({20: False})
    await hass.async_block_till_done()
    assert hass.states.get(LIGHT).state == "off"
    fake_hub.announce({101: "BQAAAA=="})
    await hass.async_block_till_done()
    assert hass.states.get(LIGHT).state == "off"
    announced = init_integration.runtime_data.announcements
    assert [entry["dps"] for entry in announced] == [{"20": False}, {"101": "BQAAAA=="}]


async def test_pattern_waits_for_the_hub_to_come_on(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """From off, power goes first and the pattern follows after a pause."""
    fake_hub.announce({20: False})
    waits: list[list[int]] = []

    async def fake_sleep(_seconds: float) -> None:
        waits.append([dp for dp, _ in fake_hub.writes])

    coordinator = init_integration.runtime_data
    with patch("custom_components.gemstone_hub1.coordinator.asyncio.sleep", fake_sleep):
        await coordinator.async_play_library(VINTAGE)
    assert waits[0] == [20]
    assert [dp for dp, _ in fake_hub.writes] == [20, 101]


async def _reload(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()


async def test_pattern_survives_a_restart(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    fake_hub: FakeHub,
    hass_storage: dict[str, Any],
) -> None:
    """What was showing comes back, from storage, without touching the lights."""
    fake_hub.announce({101: VINTAGE.pattern.encode()})
    await hass.async_block_till_done()
    # Home Assistant writes everything out like this when it stops.
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    stored = hass_storage["gemstone_hub1.saved"]["data"]["playing"]
    assert stored[init_integration.entry_id]["dp101"] == VINTAGE.pattern.encode()

    saved = SavedPatterns(hass)
    await saved.async_load()
    domain_data(hass).saved = saved
    await _reload(hass, init_integration)
    assert hass.states.get(LIGHT).attributes["pattern"] == VINTAGE.label
    assert fake_hub.writes == []


async def test_colour_survives_a_restart(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """The same goes for a live colour."""
    fake_hub.announce({101: encode_live_color((0, 0, 0, 255))})
    await hass.async_block_till_done()
    await _reload(hass, init_integration)
    assert hass.states.get(LIGHT).attributes["rgbw_color"] == (0, 0, 0, 255)


async def test_nothing_restored_after_another_change(
    hass: HomeAssistant, init_integration: MockConfigEntry, fake_hub: FakeHub
) -> None:
    """A plain colour set meanwhile wins over the remembered pattern."""
    fake_hub.announce({101: VINTAGE.pattern.encode()})
    await hass.async_block_till_done()
    fake_hub.dps[21] = "colour"
    fake_hub.dps[24] = "00f003e803e8"
    await _reload(hass, init_integration)
    assert hass.states.get(LIGHT).attributes["pattern"] is None
    assert domain_data(hass).saved.playing == {}


class FakeSocketDevice:
    """A tinytuya.Device whose announcements come from a queue."""

    def __init__(self) -> None:
        """Start connected."""
        self.inbox: queue.Queue[Any] = queue.Queue()
        self.socket: object | None = object()
        self.closed = False

    def status(self) -> dict[str, Any]:
        """Return a full status."""
        return {"dps": {"20": True}}

    def updatedps(self, index: list[int], nowait: bool = False) -> None:
        """Do nothing."""

    def heartbeat(self, nowait: bool = True) -> None:
        """Do nothing."""

    def receive(self) -> Any:
        """Return the next message, or None after a short timeout."""
        try:
            return self.inbox.get(timeout=0.05)
        except queue.Empty:
            return None

    def set_socketPersistent(self, persist: bool) -> None:
        """Drop the connection."""
        self.socket = None

    def close(self) -> None:
        """Mark closed."""
        self.closed = True


def test_listener_reports_and_steps_aside() -> None:
    """The thread reports DPs, frees its connection on request and stops."""
    device = FakeSocketDevice()
    heard: list[dict[int, Any]] = []
    got = threading.Event()

    def on_dps(dps: dict[int, Any]) -> None:
        heard.append(dps)
        if 101 in dps:
            got.set()

    listener = HubListener("test", lambda: device, on_dps)
    listener.start()
    device.inbox.put({"dps": {"101": "AAAA", "x": 1}})
    assert got.wait(5)
    assert heard == [{20: True}, {101: "AAAA"}]
    assert listener.connected
    listener.step_aside()
    for _ in range(100):
        if device.closed:
            break
        threading.Event().wait(0.02)
    assert device.closed
    assert not listener.connected
    assert listener.times_stepped_aside == 1
    listener.stop()
    assert not any(t.name == "test" for t in threading.enumerate())
