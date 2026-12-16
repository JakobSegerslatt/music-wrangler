"""Spotify-inloggning och läsning av egna spellistor."""

from __future__ import annotations

import base64
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from .library import DATA_DIR, REPO_ROOT

TOKEN_URL = "https://accounts.spotify.com/api/token"
AUTHORIZE_URL = "https://accounts.spotify.com/authorize"
API_ROOT = "https://api.spotify.com/v1"
SCOPES = "playlist-read-private playlist-read-collaborative"
DEFAULT_REDIRECT = "http://127.0.0.1:4200/api/spotify/callback"
PLAYLIST_RE = re.compile(
    r"(?:open\.spotify\.com/(?:intl-[a-z]{2}/)?playlist/|spotify:playlist:)([A-Za-z0-9]+)"
)


class SpotifyError(Exception):
    """Något gick fel mot Spotify. Meddelandet visas för användaren."""


@dataclass(frozen=True)
class SpotifyTrack:
    title: str
    artists: str
    duration: float | None

    @property
    def label(self) -> str:
        if self.artists:
            return f"{self.artists} - {self.title}"
        return self.title

    @property
    def search_query(self) -> str:
        return self.label


@dataclass
class SpotifyTokens:
    access_token: str
    refresh_token: str
    expires_at: float

    @property
    def expired(self) -> bool:
        return time.time() >= self.expires_at - 60


def load_dotenv(path: Path | None = None) -> None:
    """Läser nyckel=värde från .env utan att skriva över redan satta miljövariabler."""
    env_path = path or REPO_ROOT / ".env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, value)


def playlist_id(url: str) -> str | None:
    match = PLAYLIST_RE.search(url.strip())
    return match.group(1) if match else None


def is_spotify_playlist(url: str) -> bool:
    return playlist_id(url) is not None


class Spotify:
    def __init__(self, path: Path | None = None):
        self.path = path or DATA_DIR / "spotify.json"
        self._lock = threading.Lock()
        self._pending: dict[str, float] = {}
        self._tokens: SpotifyTokens | None = self._read()

    @property
    def client_id(self) -> str:
        return os.environ.get("SPOTIFY_CLIENT_ID", "").strip()

    @property
    def client_secret(self) -> str:
        return os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip()

    @property
    def redirect_uri(self) -> str:
        return os.environ.get("SPOTIFY_REDIRECT_URI", DEFAULT_REDIRECT).strip() or DEFAULT_REDIRECT

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret)

    @property
    def connected(self) -> bool:
        return self._tokens is not None and bool(self._tokens.refresh_token)

    def status(self) -> dict[str, bool | str]:
        return {
            "configured": self.configured,
            "connected": self.connected,
            "redirectUri": self.redirect_uri,
        }

    def authorize_url(self) -> str:
        if not self.configured:
            raise SpotifyError(
                "Spotify är inte konfigurerat. Lägg SPOTIFY_CLIENT_ID och "
                "SPOTIFY_CLIENT_SECRET i .env och starta om servern."
            )
        state = secrets.token_urlsafe(16)
        with self._lock:
            cutoff = time.time() - 600
            self._pending = {key: stamp for key, stamp in self._pending.items() if stamp >= cutoff}
            self._pending[state] = time.time()
        query = urllib.parse.urlencode(
            {
                "response_type": "code",
                "client_id": self.client_id,
                "scope": SCOPES,
                "redirect_uri": self.redirect_uri,
                "state": state,
            }
        )
        return f"{AUTHORIZE_URL}?{query}"

    def finish_login(self, code: str | None, state: str | None, error: str | None) -> None:
        if error:
            raise SpotifyError("Spotify-inloggningen avbröts.")
        if not code or not state:
            raise SpotifyError("Spotify skickade tillbaka ett ofullständigt svar.")
        with self._lock:
            stamp = self._pending.pop(state, None)
        if stamp is None or time.time() - stamp > 600:
            raise SpotifyError("Spotify-inloggningen gick ut. Försök igen.")
        payload = self._token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri,
            }
        )
        refresh = payload.get("refresh_token")
        if not refresh:
            raise SpotifyError("Spotify skickade ingen refresh-token.")
        self._store(
            SpotifyTokens(
                access_token=payload["access_token"],
                refresh_token=refresh,
                expires_at=time.time() + float(payload.get("expires_in", 3600)),
            )
        )

    def playlist_tracks(self, url: str) -> tuple[str, list[SpotifyTrack]]:
        playlist = playlist_id(url)
        if not playlist:
            raise SpotifyError("Det ser inte ut som en Spotify-spellista.")
        if not self.connected:
            raise SpotifyError("Koppla Spotify först.")
        meta = self._api(f"/playlists/{playlist}")
        name = str(meta.get("name") or "Spotify-spellista")
        tracks: list[SpotifyTrack] = []
        offset = 0
        # /items är det nya namnet; /tracks finns kvar som reserv.
        path_suffix = "items"
        while True:
            try:
                page = self._playlist_page(playlist, offset, path_suffix)
            except SpotifyError as error:
                if path_suffix == "items" and offset == 0 and "hittades inte" in str(error).lower():
                    path_suffix = "tracks"
                    continue
                raise
            for entry in page.get("items") or []:
                item = entry.get("item") or entry.get("track")
                if not item or item.get("is_local"):
                    continue
                # Episoder och annat skräp hoppas över.
                if item.get("type") and item.get("type") != "track":
                    continue
                title = (item.get("name") or "").strip()
                if not title:
                    continue
                artists = ", ".join(
                    artist.get("name")
                    for artist in (item.get("artists") or [])
                    if artist.get("name")
                )
                duration_ms = item.get("duration_ms")
                tracks.append(
                    SpotifyTrack(
                        title=title,
                        artists=artists,
                        duration=(duration_ms / 1000.0) if duration_ms else None,
                    )
                )
            if not page.get("next"):
                break
            offset += 50
            if offset > 2000:
                break
        if not tracks:
            raise SpotifyError(
                "Spellistan var tom, eller så har du inte behörighet att läsa den. "
                "Du kan bara importera spellistor som du äger eller samarbetar kring."
            )
        return name, tracks

    def _access_token(self) -> str:
        tokens = self._tokens
        if tokens is None:
            raise SpotifyError("Koppla Spotify först.")
        if not tokens.expired:
            return tokens.access_token
        payload = self._token_request(
            {
                "grant_type": "refresh_token",
                "refresh_token": tokens.refresh_token,
            }
        )
        refreshed = SpotifyTokens(
            access_token=payload["access_token"],
            refresh_token=payload.get("refresh_token") or tokens.refresh_token,
            expires_at=time.time() + float(payload.get("expires_in", 3600)),
        )
        self._store(refreshed)
        return refreshed.access_token

    def _api(self, path: str, params: dict[str, str] | None = None) -> dict:
        query = f"?{urllib.parse.urlencode(params)}" if params else ""
        request = urllib.request.Request(
            f"{API_ROOT}{path}{query}",
            headers={"Authorization": f"Bearer {self._access_token()}"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", errors="replace")
            if error.code == 401:
                raise SpotifyError("Spotify-sessionen har gått ut. Koppla Spotify igen.") from error
            if error.code == 403:
                raise SpotifyError(
                    "Spotify nekade åtkomst till spellistan. "
                    "Du kan bara importera spellistor som du äger eller samarbetar kring."
                ) from error
            if error.code == 404:
                raise SpotifyError("Spellistan hittades inte.") from error
            raise SpotifyError(f"Spotify svarade {error.code}. {body}") from error
        except urllib.error.URLError as error:
            raise SpotifyError(f"Kunde inte nå Spotify. ({error.reason})") from error

    def _playlist_page(self, playlist: str, offset: int, path_suffix: str) -> dict:
        return self._api(
            f"/playlists/{playlist}/{path_suffix}",
            {
                "limit": "50",
                "offset": str(offset),
                "additional_types": "track",
            },
        )

    def _token_request(self, form: dict[str, str]) -> dict:
        if not self.configured:
            raise SpotifyError("Spotify är inte konfigurerat.")
        auth = base64.b64encode(f"{self.client_id}:{self.client_secret}".encode()).decode()
        request = urllib.request.Request(
            TOKEN_URL,
            data=urllib.parse.urlencode(form).encode(),
            headers={
                "Authorization": f"Basic {auth}",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", errors="replace")
            raise SpotifyError(f"Spotify-token misslyckades ({error.code}). {body}") from error
        except urllib.error.URLError as error:
            raise SpotifyError(f"Kunde inte nå Spotify. ({error.reason})") from error

    def _store(self, tokens: SpotifyTokens) -> None:
        with self._lock:
            self._tokens = tokens
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(
                json.dumps(
                    {
                        "access_token": tokens.access_token,
                        "refresh_token": tokens.refresh_token,
                        "expires_at": tokens.expires_at,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

    def _read(self) -> SpotifyTokens | None:
        if not self.path.is_file():
            return None
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            return SpotifyTokens(
                access_token=str(raw["access_token"]),
                refresh_token=str(raw["refresh_token"]),
                expires_at=float(raw["expires_at"]),
            )
        except (OSError, KeyError, TypeError, ValueError, json.JSONDecodeError):
            return None
