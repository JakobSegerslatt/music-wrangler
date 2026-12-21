"""HTTP-gränssnittet som webbappen pratar med."""

import base64
import os
import secrets
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import quote

from fastapi import FastAPI, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .audio import AudioError, wav_to_mp3
from .library import API_ROOT, DATA_DIR, REPO_ROOT, Library, Song
from .pipeline import Worker
from .sets import (
    SETTING_KEYS,
    OrderMismatch,
    QuizSet,
    Region,
    Sets,
    SongSetup,
    UnknownSet,
    UnknownSong,
)
from .spotify import Spotify, SpotifyError, is_spotify_playlist, load_dotenv

AMBIENCE_DIRS = (API_ROOT / "assets" / "ambience", DATA_DIR / "ambience")
AMBIENCE_SUFFIXES = {".mp3", ".ogg", ".wav", ".flac", ".m4a"}

load_dotenv(REPO_ROOT / ".env")
# Locally Vite serves the web app. The Docker image puts the built app here.
WEB_DIST = REPO_ROOT / "apps" / "web" / "dist"
PASSWORD = os.environ.get("MUSIKQUIZ_PASSWORD", "")
library = Library(DATA_DIR / "songs")
sets = Sets(DATA_DIR / "sets.json", [song.id for song in library.all()])
worker = Worker(library)
spotify = Spotify()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Det som inte hann bli klart förra gången börjar om.
    for song in library.all():
        if song.status not in ("ready", "error"):
            library.update(song.id, status="queued", progress=0.0)
            worker.enqueue(song.id)
    worker.start()
    yield


app = FastAPI(title="Musikquiz", lifespan=lifespan)


def _password_ok(header: str) -> bool:
    scheme, _, encoded = header.partition(" ")
    if scheme.lower() != "basic":
        return False
    try:
        given = base64.b64decode(encoded).decode().partition(":")[2]
    except ValueError:
        return False
    return secrets.compare_digest(given.encode(), PASSWORD.encode())


@app.middleware("http")
async def require_password(request: Request, call_next):
    """With MUSIKQUIZ_PASSWORD set, the browser asks for it. The user name is ignored."""
    if PASSWORD and not _password_ok(request.headers.get("authorization", "")):
        return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="Musikquiz", charset="UTF-8"'})
    return await call_next(request)


def _song(song_id: str) -> Song:
    song = library.find(song_id)
    if song is None:
        raise HTTPException(404, "Låten finns inte.")
    return song


@app.get("/api/songs")
def list_songs() -> list[Song]:
    return library.all()


class LinkRequest(BaseModel):
    url: str
    setId: str


def _set(set_id: str) -> QuizSet:
    quiz_set = sets.find(set_id)
    if quiz_set is None:
        raise HTTPException(404, "Spellistan finns inte.")
    return quiz_set


def _add_to_set(set_id: str, song_id: str) -> None:
    try:
        sets.add_song(set_id, song_id)
    except UnknownSet:
        library.delete(song_id)
        raise HTTPException(404, "Spellistan finns inte.") from None


@app.post("/api/songs/link")
def add_from_link(request: LinkRequest) -> Song:
    url = request.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "Länken måste börja med http:// eller https://.")
    if is_spotify_playlist(url):
        raise HTTPException(400, "Använd Spotify-importen för spellistor.")
    _set(request.setId)
    song = library.create(title=url, url=url)
    _add_to_set(request.setId, song.id)
    worker.enqueue(song.id)
    return song


class SpotifyImportRequest(BaseModel):
    url: str


class SpotifyImportResult(BaseModel):
    setId: str
    name: str
    added: int
    songs: list[Song]


@app.get("/api/spotify/status")
def spotify_status() -> dict:
    return spotify.status()


@app.get("/api/spotify/login")
def spotify_login() -> RedirectResponse:
    try:
        return RedirectResponse(spotify.authorize_url())
    except SpotifyError as error:
        raise HTTPException(400, str(error)) from error


@app.get("/api/spotify/callback")
def spotify_callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    try:
        spotify.finish_login(code, state, error)
    except SpotifyError as cause:
        return RedirectResponse(f"/?spotify=error&message={quote(str(cause))}")
    return RedirectResponse("/?spotify=connected")


@app.post("/api/songs/spotify")
def add_from_spotify(request: SpotifyImportRequest) -> SpotifyImportResult:
    url = request.url.strip()
    try:
        name, tracks = spotify.playlist_tracks(url)
    except SpotifyError as error:
        status = 401 if "Koppla Spotify" in str(error) else 400
        raise HTTPException(status, str(error)) from error

    # Återanvänd låtar som redan finns i biblioteket, så samma ljud inte laddas ner igen.
    by_key = {
        (song.searchQuery or song.title).casefold(): song
        for song in library.all()
    }
    song_ids: list[str] = []
    created: list[Song] = []
    seen: set[str] = set()
    for track in tracks:
        key = track.search_query.casefold()
        if key in seen:
            continue
        seen.add(key)
        existing = by_key.get(key)
        if existing is not None:
            song_ids.append(existing.id)
            created.append(existing)
            continue
        song = library.create(
            title=track.label,
            search_query=track.search_query,
            target_duration=track.duration,
        )
        by_key[key] = song
        song_ids.append(song.id)
        created.append(song)
        worker.enqueue(song.id)

    quiz_set = sets.create(name, song_ids)
    return SpotifyImportResult(setId=quiz_set.id, name=quiz_set.name, added=len(created), songs=created)


@app.post("/api/songs/upload")
def add_from_file(file: UploadFile, setId: str = Form()) -> Song:
    _set(setId)
    name = Path(file.filename or "Uppladdad låt")
    song = library.create(title=name.stem)
    # Bara ändelsen tas från det uppladdade namnet, och bara om den är ofarlig.
    suffix = name.suffix if name.suffix[1:].isalnum() else ".bin"
    with open(library.directory(song.id) / f"source{suffix}", "wb") as target:
        shutil.copyfileobj(file.file, target)
    _add_to_set(setId, song.id)
    worker.enqueue(song.id)
    return song


@app.delete("/api/songs/{song_id}", status_code=204)
def delete_song(song_id: str) -> None:
    song = _song(song_id)
    if song.status in ("downloading", "separating"):
        raise HTTPException(409, "Låten bearbetas. Vänta tills den är klar och ta bort den sedan.")
    sets.forget_song(song_id)
    library.delete(song_id)


class SetRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@app.get("/api/sets")
def list_sets() -> list[QuizSet]:
    return sets.all()


@app.post("/api/sets")
def create_set(request: SetRequest) -> QuizSet:
    name = request.name.strip()
    if not name:
        raise HTTPException(400, "Spellistan behöver ett namn.")
    return sets.create(name)


@app.patch("/api/sets/{set_id}")
def rename_set(set_id: str, request: SetRequest) -> QuizSet:
    name = request.name.strip()
    if not name:
        raise HTTPException(400, "Spellistan behöver ett namn.")
    try:
        return sets.rename(set_id, name)
    except UnknownSet:
        raise HTTPException(404, "Spellistan finns inte.") from None


@app.delete("/api/sets/{set_id}", status_code=204)
def delete_set(set_id: str) -> None:
    _set(set_id)
    sets.delete(set_id)


class SoundRequest(BaseModel):
    settings: dict[str, float] | None = None
    ambience: str | None = None


@app.put("/api/sets/{set_id}/sound")
def save_set_sound(set_id: str, request: SoundRequest) -> QuizSet:
    _set(set_id)
    return sets.save_sound(set_id, _clean_settings(request.settings), _clean_text(request.ambience))


class SongRequest(BaseModel):
    songId: str


@app.post("/api/sets/{set_id}/songs")
def add_song_to_set(set_id: str, request: SongRequest) -> QuizSet:
    _set(set_id)
    _song(request.songId)
    return sets.add_song(set_id, request.songId)


@app.delete("/api/sets/{set_id}/songs/{song_id}", status_code=204)
def remove_song_from_set(set_id: str, song_id: str) -> None:
    _set(set_id)
    sets.remove_song(set_id, song_id)


class OrderRequest(BaseModel):
    songIds: list[str]


@app.put("/api/sets/{set_id}/order")
def reorder_set(set_id: str, request: OrderRequest) -> QuizSet:
    _set(set_id)
    try:
        return sets.reorder(set_id, request.songIds)
    except OrderMismatch:
        raise HTTPException(400, "Ordningen måste innehålla samma låtar som spellistan.") from None


def _clean_settings(raw: dict[str, float] | None) -> dict[str, float] | None:
    if raw is None:
        return None
    cleaned: dict[str, float] = {}
    for key, value in raw.items():
        if key not in SETTING_KEYS or isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(400, "Inställningarna innehåller något som inte är ett tal.")
        cleaned[key] = float(value)
    return cleaned or None


def _clean_text(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if len(text) > 180:
        raise HTTPException(400, "Texten får vara högst 180 tecken.")
    return text


class SetupRequest(BaseModel):
    settings: dict[str, float] | None = None
    region: Region | None = None
    clipName: str | None = None
    ambience: str | None = None


@app.put("/api/sets/{set_id}/songs/{song_id}")
def save_song_setup(set_id: str, song_id: str, request: SetupRequest) -> SongSetup:
    _set(set_id)
    _song(song_id)
    if request.region is not None and request.region.end <= request.region.start:
        raise HTTPException(400, "Klippet måste sluta efter att det börjar.")
    setup = SongSetup(
        songId=song_id,
        settings=_clean_settings(request.settings),
        region=request.region,
        clipName=_clean_text(request.clipName),
        ambience=_clean_text(request.ambience),
    )
    try:
        return sets.save_setup(set_id, song_id, setup)
    except UnknownSong:
        raise HTTPException(404, "Låten finns inte i spellistan.") from None


@app.get("/api/songs/{song_id}/stems/{stem}")
def get_stem(song_id: str, stem: Literal["vocals", "drums", "bass", "other"]) -> FileResponse:
    if _song(song_id).status != "ready":
        raise HTTPException(409, "Låten är inte uppdelad än.")
    return FileResponse(
        library.stem(song_id, stem),
        media_type="audio/wav",
        headers={"Cache-Control": "public, max-age=86400"},
    )


def _ambience_files() -> dict[str, Path]:
    return {
        path.name: path
        for directory in AMBIENCE_DIRS
        if directory.is_dir()
        for path in sorted(directory.iterdir())
        if path.suffix.lower() in AMBIENCE_SUFFIXES
    }


class Ambience(BaseModel):
    name: str
    url: str


@app.get("/api/ambience")
def list_ambience() -> list[Ambience]:
    return [
        Ambience(name=path.stem, url=f"/api/ambience/{name}")
        for name, path in _ambience_files().items()
    ]


@app.get("/api/ambience/{name}")
def get_ambience(name: str) -> FileResponse:
    path = _ambience_files().get(name)
    if path is None:
        raise HTTPException(404, "Publikljudet finns inte.")
    return FileResponse(path)


@app.post("/api/mp3")
def convert_to_mp3(file: UploadFile) -> Response:
    try:
        mp3 = wav_to_mp3(file.file.read())
    except AudioError as error:
        raise HTTPException(400, f"Klippet gick inte att göra om till mp3. {error}") from error
    return Response(mp3, media_type="audio/mpeg")


if WEB_DIST.is_dir():
    app.mount("/", StaticFiles(directory=WEB_DIST, html=True), name="web")
