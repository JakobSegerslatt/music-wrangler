"""Set är spellistor. Ljudet hör till setet, och en låt kan ha en egen mix. Allt sparas i data/sets.json."""

import json
import threading
import time
import uuid
from pathlib import Path

from pydantic import BaseModel, Field

class UnknownSet(Exception):
    """Setet finns inte."""


class UnknownSong(Exception):
    """Låten finns inte i setet."""


class OrderMismatch(Exception):
    """Den nya ordningen innehåller inte samma låtar som setet."""


SETTING_KEYS = {
    "vocals",
    "drums",
    "bass",
    "other",
    "bassDb",
    "trebleDb",
    "muffle",
    "tinny",
    "reverb",
    "roomSeconds",
    "crowd",
    "speed",
}


class Region(BaseModel):
    start: float = Field(ge=0, le=24 * 60 * 60)
    end: float = Field(gt=0, le=24 * 60 * 60)


class SongSetup(BaseModel):
    songId: str
    # Null betyder att låten använder setets ljud.
    settings: dict[str, float] | None = None
    region: Region | None = None
    clipName: str | None = None
    ambience: str | None = None


class QuizSet(BaseModel):
    id: str
    name: str
    created: float
    settings: dict[str, float] | None = None
    ambience: str | None = None
    songs: list[SongSetup] = []


def _same_mix(left: dict[str, float] | None, right: dict[str, float] | None) -> bool:
    if not left or not right:
        return False
    return all(abs(float(left.get(key, 0)) - float(right.get(key, 0))) < 1e-4 for key in SETTING_KEYS)


class Sets:
    def __init__(self, path: Path, initial_song_ids: list[str] | None = None):
        self.path = path
        self._lock = threading.Lock()
        if path.exists():
            self._sets = [QuizSet.model_validate(item) for item in json.loads(path.read_text(encoding="utf-8"))]
            self._share_common_sound()
        else:
            # Första starten får ett set, så att låtar som redan finns har någonstans att ligga.
            self._sets = [
                QuizSet(
                    id=uuid.uuid4().hex,
                    name="Spellista 1",
                    created=time.time(),
                    songs=[SongSetup(songId=song_id) for song_id in initial_song_ids or []],
                )
            ]
            self._write()

    def all(self) -> list[QuizSet]:
        with self._lock:
            return sorted(self._sets, key=lambda item: item.created)

    def find(self, set_id: str) -> QuizSet | None:
        with self._lock:
            return next((item for item in self._sets if item.id == set_id), None)

    def create(self, name: str, song_ids: list[str] | None = None) -> QuizSet:
        quiz_set = QuizSet(
            id=uuid.uuid4().hex,
            name=name.strip(),
            created=time.time(),
            songs=[SongSetup(songId=song_id) for song_id in song_ids or []],
        )
        with self._lock:
            self._sets.append(quiz_set)
            self._write()
        return quiz_set

    def rename(self, set_id: str, name: str) -> QuizSet:
        with self._lock:
            quiz_set = self._require(set_id)
            quiz_set.name = name.strip()
            self._write()
            return quiz_set

    def delete(self, set_id: str) -> None:
        with self._lock:
            self._sets = [item for item in self._sets if item.id != set_id]
            self._write()

    def add_song(self, set_id: str, song_id: str) -> QuizSet:
        with self._lock:
            quiz_set = self._require(set_id)
            if not any(song.songId == song_id for song in quiz_set.songs):
                quiz_set.songs.append(SongSetup(songId=song_id))
                self._write()
            return quiz_set

    def reorder(self, set_id: str, song_ids: list[str]) -> QuizSet:
        """Byter plats på låtarna. Inställningarna följer med varje låt."""
        with self._lock:
            quiz_set = self._require(set_id)
            current = [song.songId for song in quiz_set.songs]
            if len(song_ids) != len(current) or set(song_ids) != set(current):
                raise OrderMismatch()
            by_id = {song.songId: song for song in quiz_set.songs}
            quiz_set.songs = [by_id[song_id] for song_id in song_ids]
            self._write()
            return quiz_set

    def remove_song(self, set_id: str, song_id: str) -> None:
        with self._lock:
            quiz_set = self._require(set_id)
            quiz_set.songs = [song for song in quiz_set.songs if song.songId != song_id]
            self._write()

    def forget_song(self, song_id: str) -> None:
        """Tar bort låten ur alla set, till exempel när ljudfilerna raderas."""
        with self._lock:
            for quiz_set in self._sets:
                quiz_set.songs = [song for song in quiz_set.songs if song.songId != song_id]
            self._write()

    def save_sound(
        self,
        set_id: str,
        settings: dict[str, float] | None,
        ambience: str | None,
    ) -> QuizSet:
        with self._lock:
            quiz_set = self._require(set_id)
            quiz_set.settings = settings
            quiz_set.ambience = ambience
            self._write()
            return quiz_set

    def save_setup(self, set_id: str, song_id: str, setup: SongSetup) -> SongSetup:
        with self._lock:
            quiz_set = self._require(set_id)
            for index, song in enumerate(quiz_set.songs):
                if song.songId == song_id:
                    quiz_set.songs[index] = setup
                    self._write()
                    return setup
            raise UnknownSong(song_id)

    def _share_common_sound(self) -> None:
        """Lyfter den vanligaste mixen till setet. Låtar som låter likadant ärver den."""
        changed = False
        for quiz_set in self._sets:
            if quiz_set.settings is None:
                counts: dict[str, tuple[int, dict[str, float]]] = {}
                first_index: dict[str, int] = {}
                for index, song in enumerate(quiz_set.songs):
                    if not song.settings:
                        continue
                    key = json.dumps(song.settings, sort_keys=True)
                    count, _settings = counts.get(key, (0, song.settings))
                    counts[key] = (count + 1, song.settings)
                    first_index.setdefault(key, index)
                if counts:
                    chosen = max(counts, key=lambda item: (counts[item][0], -first_index[item]))
                    quiz_set.settings = dict(counts[chosen][1])
                    changed = True
            if quiz_set.ambience is None:
                ambience_counts: dict[str, int] = {}
                for song in quiz_set.songs:
                    if song.ambience:
                        ambience_counts[song.ambience] = ambience_counts.get(song.ambience, 0) + 1
                if ambience_counts:
                    quiz_set.ambience = max(ambience_counts, key=lambda name: ambience_counts[name])
                    changed = True
            for song in quiz_set.songs:
                ambience_differs = song.ambience is not None and song.ambience != quiz_set.ambience
                if _same_mix(song.settings, quiz_set.settings) and not ambience_differs:
                    song.settings = None
                    changed = True
                if song.ambience is not None and song.ambience == quiz_set.ambience:
                    song.ambience = None
                    changed = True
                if song.settings is None and ambience_differs and quiz_set.settings:
                    song.settings = dict(quiz_set.settings)
                    changed = True
        if changed:
            self._write()

    def _require(self, set_id: str) -> QuizSet:
        quiz_set = next((item for item in self._sets if item.id == set_id), None)
        if quiz_set is None:
            raise UnknownSet(set_id)
        return quiz_set

    def _write(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".json.tmp")
        temporary.write_text(
            json.dumps([item.model_dump() for item in self._sets], indent=2),
            encoding="utf-8",
        )
        temporary.replace(self.path)
