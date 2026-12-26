"""Favourites, recent and own patterns, and what each hub was showing.

Shared by every hub and every user, and kept in Home Assistant's storage. The
own patterns are also merged into the library under the folder "My patterns", so
that they are recognised when they play.
"""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store

from .const import DOMAIN, MY_PATTERNS_FOLDER, SIGNAL_SAVED_CHANGED
from .library import LibraryPattern, PatternLibrary
from .protocol import Pattern

_STORAGE_VERSION = 1
_SAVE_DELAY = 2
MAX_RECENT = 12
MAX_NAME_LENGTH = 40


class SavedPatterns:
    """Load, change and store what people saved."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Prepare an empty collection. Call async_load before use."""
        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, _STORAGE_VERSION, f"{DOMAIN}.saved"
        )
        self.favourites: list[list[str]] = []
        self.recent: list[list[str]] = []
        self.own: dict[str, str] = {}
        # Per config entry: the DP 101 value showing, and the plain mode and
        # colour the hub reported with it.
        self.playing: dict[str, dict[str, Any]] = {}

    async def async_load(self) -> None:
        """Read the stored collection."""
        data = await self._store.async_load() or {}
        self.favourites = [list(key) for key in data.get("favourites", [])]
        self.recent = [list(key) for key in data.get("recent", [])]
        self.own = dict(data.get("own", {}))
        self.playing = dict(data.get("playing", {}))

    def as_dict(self) -> dict[str, Any]:
        """Return what the card shows."""
        return {
            "favourites": self.favourites,
            "recent": self.recent,
            "own": self.own,
        }

    def _stored(self) -> dict[str, Any]:
        return {**self.as_dict(), "playing": self.playing}

    @callback
    def remember_playing(self, entry_id: str, playing: dict[str, Any] | None) -> None:
        """Keep what a hub shows for after a restart. None forgets it."""
        if self.playing.get(entry_id) == playing:
            return
        if playing is None:
            del self.playing[entry_id]
        else:
            self.playing[entry_id] = playing
        self._store.async_delay_save(self._stored, _SAVE_DELAY)

    def merged_into(self, library: PatternLibrary) -> PatternLibrary:
        """Return the library with the own patterns in their folder."""
        entries = [entry for entry in library if entry.folder != MY_PATTERNS_FOLDER]
        for name, dp101 in self.own.items():
            try:
                pattern = Pattern.decode(dp101)
            except ValueError:
                continue
            entries.append(LibraryPattern(MY_PATTERNS_FOLDER, name, pattern))
        return PatternLibrary(
            entries,
            skipped=library.skipped,
            duplicates_dropped=library.duplicates_dropped,
            renamed=library.renamed,
        )

    @callback
    def set_favourite(self, folder: str, name: str, favourite: bool) -> None:
        """Star or unstar a pattern. New ones go last."""
        key = [folder, name]
        if favourite == (key in self.favourites):
            return
        if favourite:
            self.favourites.append(key)
        else:
            self.favourites.remove(key)
        self._changed()

    @callback
    def note_played(self, source: tuple[str, str]) -> None:
        """Put a library pattern first among the recent ones."""
        key = list(source)
        if self.recent[:1] == [key]:
            return
        self.recent = [key, *(k for k in self.recent if k != key)][:MAX_RECENT]
        self._changed()

    @callback
    def save_own(self, name: str, pattern: Pattern) -> None:
        """Add an own pattern, or replace the one of that name."""
        self.own[name] = pattern.encode()
        self._changed()

    @callback
    def delete_own(self, name: str) -> None:
        """Delete an own pattern everywhere it is listed."""
        if self.own.pop(name, None) is None:
            return
        key = [MY_PATTERNS_FOLDER, name]
        self.favourites = [k for k in self.favourites if k != key]
        self.recent = [k for k in self.recent if k != key]
        self._changed()

    @callback
    def _changed(self) -> None:
        self._store.async_delay_save(self._stored, _SAVE_DELAY)
        async_dispatcher_send(self._hass, SIGNAL_SAVED_CHANGED)
