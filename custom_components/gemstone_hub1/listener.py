"""Hold one connection to the hub open and report what it announces.

Tuya devices send every data point change to the clients connected to them,
whoever made the change. That is the only way to learn which pattern the phone
app started: a status query never returns DP 101.

This runs in its own thread because tinytuya blocks. The hub may accept only a
few connections, so commands come first: when one cannot connect, the client
calls ``step_aside`` and the listener stays disconnected for a while. The phone
app is unaffected either way, as it falls back to the cloud.

Never log the tinytuya Device object: its repr includes the local key.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from typing import Any

import tinytuya

from .const import (
    LISTEN_EXTRA_DPS,
    LISTEN_HEARTBEAT,
    LISTEN_PAUSE,
    LISTEN_RECONNECT_DELAY,
)

_LOGGER = logging.getLogger(__name__)


class HubListener:
    """Listen for announcements in a background thread."""

    def __init__(
        self,
        name: str,
        make_device: Callable[[], tinytuya.Device],
        on_dps: Callable[[dict[int, Any]], None],
    ) -> None:
        """Store the callbacks. ``on_dps`` is called from the thread."""
        self._make_device = make_device
        self._on_dps = on_dps
        self._stop = threading.Event()
        self._device: tinytuya.Device | None = None
        self._paused_until = 0.0
        self.connected = False
        self.times_stepped_aside = 0
        self._thread = threading.Thread(target=self._run, name=name, daemon=True)

    def start(self) -> None:
        """Start listening."""
        self._thread.start()

    def stop(self) -> None:
        """Stop and wait for the thread. Blocking."""
        self._stop.set()
        self._drop()
        self._thread.join(timeout=10)

    def step_aside(self) -> None:
        """Free the connection for a while so that a command can use it."""
        if not self.connected:
            return
        self.times_stepped_aside += 1
        self._paused_until = time.monotonic() + LISTEN_PAUSE
        self._drop()

    def _drop(self) -> None:
        if (device := self._device) is not None:
            # Also wakes a read that is waiting on this socket.
            device.set_socketPersistent(False)

    def _run(self) -> None:
        while not self._stop.is_set():
            wait = self._paused_until - time.monotonic()
            if wait > 0:
                self._stop.wait(wait)
                continue
            try:
                self._listen()
            except Exception as err:  # tinytuya can raise almost anything
                _LOGGER.debug("Listener lost its connection: %s", type(err).__name__)
            finally:
                self.connected = False
                if (device := self._device) is not None:
                    self._device = None
                    device.close()
            self._stop.wait(LISTEN_RECONNECT_DELAY)

    def _listen(self) -> None:
        device = self._make_device()
        self._device = device
        first = device.status()
        if not isinstance(first, dict) or "Err" in first:
            return
        self.connected = True
        self._handle(first)
        # Timers and the strip settings are not part of a status. Asking for them
        # changes nothing; whatever comes back is announced like the rest.
        device.updatedps(list(LISTEN_EXTRA_DPS), nowait=True)
        beat = time.monotonic()
        while not self._stop.is_set() and time.monotonic() >= self._paused_until:
            if time.monotonic() - beat >= LISTEN_HEARTBEAT:
                device.heartbeat(nowait=True)
                beat = time.monotonic()
            message = device.receive()
            if message is None:
                if device.socket is None:
                    return
                continue
            if not isinstance(message, dict):
                continue
            if str(message.get("Err")) in ("901", "902", "905", "914"):
                return
            self._handle(message)

    def _handle(self, message: dict[str, Any]) -> None:
        dps = message.get("dps")
        if not isinstance(dps, dict):
            return
        found: dict[int, Any] = {}
        for key, value in dps.items():
            try:
                found[int(key)] = value
            except (TypeError, ValueError):
                continue
        if found and not self._stop.is_set():
            self._on_dps(found)
