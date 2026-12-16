import { FormEvent, PointerEvent, useEffect, useRef, useState } from 'react';
import {
  QuizSet,
  Song,
  addFromFile,
  addFromLink,
  addSongToSet,
  deleteSet,
  deleteSong,
  createSet,
  importSpotifyPlaylist,
  isSpotifyPlaylist,
  renameSet,
  spotifyStatus,
} from './api';

/** Index där låten ska skjutas in. Listans längd betyder sist. */
function insertionIndex(list: HTMLUListElement, clientY: number): number {
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > li')];
  for (let index = 0; index < rows.length; index += 1) {
    const rect = rows[index].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return index;
  }
  return rows.length;
}

/** Ny ordning, eller null om låten redan ligger där pekaren släpptes. */
function movedIds(ids: string[], id: string, toIndex: number): string[] | null {
  const from = ids.indexOf(id);
  if (from < 0 || toIndex === from || toIndex === from + 1) return null;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(toIndex > from ? toIndex - 1 : toIndex, 0, id);
  return next;
}

function statusText(song: Song): string {
  switch (song.status) {
    case 'queued':
      return 'Väntar på sin tur';
    case 'downloading':
      return 'Hämtar ljudet';
    case 'separating':
      return `Delar upp i spår, ${Math.round(song.progress * 100)} %`;
    case 'ready':
      return 'Klar';
    case 'error':
      return song.error ?? 'Något gick fel';
  }
}

interface SongPanelProps {
  /** Låtarna i det valda setet, i setets ordning. Null tills listorna har hämtats. */
  songs: Song[] | null;
  /** Alla låtar, också de som inte ligger i det valda setet. */
  library: Song[] | null;
  sets: QuizSet[] | null;
  setId: string | null;
  selectedId: string | null;
  onSelectSet: (id: string) => void;
  onSelect: (id: string) => void;
  /** Anropas när en låt har lagts till eller tagits bort. selectId väljer den låten. */
  onChanged: (selectId?: string) => void;
  /** Anropas när ett set har skapats eller tagits bort. */
  onSetsChanged: (selectSetId?: string) => void;
  /** Sparar en ny ordning för låtarna i det öppna setet. */
  onReorder: (songIds: string[]) => Promise<void>;
  /** Låten som mashupen spelar just nu. */
  mashupSongId: string | null;
  /** Sant medan den första låten laddas. */
  mashupBusy: boolean;
  mashupError: string | null;
  onMashup: () => void;
  /** Väljer låten och börjar spela den. */
  onPlay: (id: string) => void;
  preloadLabel: string;
  preloadDisabled: boolean;
  preloadProgress: { done: number; total: number } | null;
  preloadError: string | null;
  onPreload: () => void;
}

export function SongPanel({
  songs,
  library,
  sets,
  setId,
  selectedId,
  onSelectSet,
  onSelect,
  onChanged,
  onSetsChanged,
  onReorder,
  mashupSongId,
  mashupBusy,
  mashupError,
  onMashup,
  onPlay,
  preloadLabel,
  preloadDisabled,
  preloadProgress,
  preloadError,
  onPreload,
}: SongPanelProps) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [spotify, setSpotify] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [draft, setDraft] = useState<{ mode: 'create' | 'rename'; name: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const draggingId = useRef<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const activeSet = sets?.find((quizSet) => quizSet.id === setId) ?? null;
  const ownMix = new Set(
    (activeSet?.songs ?? []).filter((entry) => entry.settings).map((entry) => entry.songId),
  );
  const mashupIndex = songs?.findIndex((song) => song.id === mashupSongId) ?? -1;
  const mashupTitle = mashupIndex >= 0 ? songs?.[mashupIndex]?.title : null;
  const readyCount = songs?.filter((song) => song.status === 'ready').length ?? 0;

  useEffect(() => {
    if (!mashupSongId) return;
    document.getElementById(`song-${mashupSongId}`)?.scrollIntoView({ block: 'nearest' });
  }, [mashupSongId]);

  useEffect(() => {
    let cancelled = false;
    spotifyStatus()
      .then((status) => {
        if (!cancelled) setSpotify({ configured: status.configured, connected: status.connected });
      })
      .catch(() => {
        if (!cancelled) setSpotify(null);
      });
    const params = new URLSearchParams(window.location.search);
    const spotifyResult = params.get('spotify');
    if (spotifyResult === 'connected') {
      setNotice('Spotify är kopplat. Klistra in en spellista och tryck Hämta.');
      setSpotify({ configured: true, connected: true });
    } else if (spotifyResult === 'error') {
      setError(params.get('message') || 'Spotify-inloggningen misslyckades.');
    }
    if (spotifyResult) {
      params.delete('spotify');
      params.delete('message');
      const query = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    }
    return () => {
      cancelled = true;
    };
  }, []);
  const elsewhere = (library ?? []).filter(
    (song) => !activeSet?.songs.some((entry) => entry.songId === song.id),
  );

  const run = async (request: Promise<Song | QuizSet>, selectId?: string) => {
    setBusy(true);
    setError(null);
    try {
      await request;
      onChanged(selectId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitLink = (event: FormEvent) => {
    event.preventDefault();
    if (!link.trim()) return;
    const url = link.trim();
    const spotifyPlaylist = isSpotifyPlaylist(url);
    if (!spotifyPlaylist && !setId) return;
    setLink('');
    setBusy(true);
    setError(null);
    setNotice(null);
    if (spotifyPlaylist) {
      importSpotifyPlaylist(url)
        .then((result) => {
          setNotice(`Skapade setet "${result.name}" med ${result.added} låtar.`);
          onSetsChanged(result.setId);
        })
        .catch((cause) => {
          const message = cause instanceof Error ? cause.message : String(cause);
          setError(message);
          if (/koppla spotify/i.test(message)) {
            setSpotify((current) =>
              current ? { ...current, connected: false } : { configured: true, connected: false },
            );
          }
        })
        .finally(() => setBusy(false));
      return;
    }
    addFromLink(url, setId!)
      .then((song) => onChanged(song.id))
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };

  const saveSet = async (event: FormEvent) => {
    event.preventDefault();
    const name = draft?.name.trim();
    if (!draft || !name) return;
    setBusy(true);
    setError(null);
    try {
      if (draft.mode === 'create') {
        const quizSet = await createSet(name);
        setDraft(null);
        onSetsChanged(quizSet.id);
      } else if (activeSet) {
        await renameSet(activeSet.id, name);
        setDraft(null);
        onSetsChanged(activeSet.id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeSet = async () => {
    if (!activeSet) return;
    if (!window.confirm(`Ta bort setet "${activeSet.name}"? Låtarna och ljudfilerna finns kvar.`)) return;
    setError(null);
    try {
      await deleteSet(activeSet.id);
      onSetsChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0 || !listRef.current || (songs?.length ?? 0) < 2) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingId.current = id;
    setDrag({ id, over: insertionIndex(listRef.current, event.clientY) });
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!draggingId.current || !listRef.current) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const panel = panelRef.current;
    if (panel) {
      const rect = panel.getBoundingClientRect();
      const edge = 56;
      if (event.clientY < rect.top + edge) panel.scrollTop -= 16;
      else if (event.clientY > rect.bottom - edge) panel.scrollTop += 16;
    }
    const over = insertionIndex(listRef.current, event.clientY);
    const id = draggingId.current;
    setDrag((current) => (current?.over === over ? current : { id, over }));
  };

  const endDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    if (!draggingId.current) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const id = draggingId.current;
    draggingId.current = null;
    const list = listRef.current;
    const over = commit && list ? insertionIndex(list, event.clientY) : null;
    setDrag(null);
    if (over === null || !songs) return;
    const next = movedIds(
      songs.map((song) => song.id),
      id,
      over,
    );
    if (!next) return;
    void onReorder(next).catch((cause) =>
      setError(cause instanceof Error ? cause.message : 'Ordningen kunde inte sparas.'),
    );
  };

  const remove = async (song: Song) => {
    if (!window.confirm(`Radera "${song.title}" och ljudfilerna?`)) return;
    try {
      await deleteSong(song.id);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <aside className="songs" ref={panelRef}>
      <h1>Musikquiz</h1>

      <div className="sets">
        {draft === null && (
          <div className="set-actions">
            <button
              type="button"
              aria-label="Nytt set"
              title="Nytt set"
              onClick={() => setDraft({ mode: 'create', name: '' })}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Byt namn"
              title="Byt namn"
              disabled={!activeSet}
              onClick={() => activeSet && setDraft({ mode: 'rename', name: activeSet.name })}
            >
              ✎
            </button>
            <button
              type="button"
              className="danger"
              aria-label="Ta bort set"
              title="Ta bort set"
              disabled={!activeSet}
              onClick={() => void removeSet()}
            >
              ×
            </button>
          </div>
        )}
        <label className="field" htmlFor="set">
          Set
          <select
            id="set"
            value={setId ?? ''}
            disabled={!sets || sets.length === 0}
            onChange={(event) => onSelectSet(event.target.value)}
          >
            {sets?.length === 0 && <option value="">Inget set</option>}
            {sets?.map((quizSet) => (
              <option key={quizSet.id} value={quizSet.id}>
                {quizSet.name}
              </option>
            ))}
          </select>
        </label>
        {draft !== null && (
          <form className="add-row" onSubmit={saveSet}>
            <input
              type="text"
              placeholder={draft.mode === 'rename' ? 'Nytt namn' : 'Namn på setet'}
              value={draft.name}
              autoFocus
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
            <button type="submit" disabled={busy || !draft.name.trim()}>
              {draft.mode === 'rename' ? 'Spara' : 'Skapa'}
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              Avbryt
            </button>
          </form>
        )}
        {songs && songs.length > 0 && (
          <div className="preload">
            <button type="button" onClick={onPreload} disabled={preloadDisabled}>
              {preloadLabel}
            </button>
            {preloadProgress && (
              <progress value={preloadProgress.done} max={preloadProgress.total} />
            )}
            {preloadError && <p className="error">{preloadError}</p>}
          </div>
        )}
      </div>

      <form className="add" onSubmit={submitLink}>
        <label htmlFor="link">Lägg till en låt</label>
        <div className="add-row">
          <input
            id="link"
            type="url"
            placeholder="YouTube-länk eller Spotify-spellista"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            disabled={busy || !setId}
          />
          <button
            type="submit"
            disabled={busy || !link.trim() || (!setId && !isSpotifyPlaylist(link))}
          >
            Hämta
          </button>
        </div>
        {spotify?.configured && !spotify.connected && (
          <a className="quiet spotify-link" href="/api/spotify/login">
            Koppla Spotify
          </a>
        )}
        {spotify?.connected && (
          <p className="hint">Spotify är kopplat. En spellista skapar ett eget set.</p>
        )}
        {notice && <p className="hint">{notice}</p>}
        <button
          type="button"
          className="quiet"
          disabled={busy || !setId}
          onClick={() => fileInput.current?.click()}
        >
          Eller ladda upp en ljudfil
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="audio/*,video/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file && setId) {
              setBusy(true);
              setError(null);
              addFromFile(file, setId)
                .then((song) => onChanged(song.id))
                .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
                .finally(() => setBusy(false));
            }
          }}
        />
        {elsewhere.length > 0 && setId && (
          <label className="field" htmlFor="existing">
            Lägg till en låt som redan finns
            <select
              id="existing"
              value=""
              disabled={busy}
              onChange={(event) => {
                const songId = event.target.value;
                if (setId && songId) void run(addSongToSet(setId, songId), songId);
              }}
            >
              <option value="">Välj låt</option>
              {elsewhere.map((song) => (
                <option key={song.id} value={song.id}>
                  {song.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {!setId && sets && <p className="empty">Skapa ett set innan du lägger till låtar.</p>}
        {error && <p className="error">{error}</p>}
      </form>

      <div className="mashup-row">
        <button type="button" onClick={onMashup} disabled={readyCount === 0 && !mashupSongId && !mashupBusy}>
          {mashupSongId || mashupBusy ? 'Stoppa mashup' : 'Mashup'}
        </button>
        {mashupBusy && !mashupSongId && <p className="hint">Förbereder första låten.</p>}
        {mashupTitle && (
          <p className="hint">
            Spelar {mashupIndex + 1}. {mashupTitle}
          </p>
        )}
        {mashupError && <p className="error">{mashupError}</p>}
      </div>

      {songs === null ? null : songs.length === 0 ? (
        <p className="empty">Inga låtar i setet.</p>
      ) : (
        <ul className={drag ? 'song-list reordering' : 'song-list'} ref={listRef}>
          {songs.map((song, index) => {
            const from = drag ? songs.findIndex((item) => item.id === drag.id) : -1;
            const showBefore = drag !== null && drag.over === index && drag.over !== from && drag.over !== from + 1;
            const showAfter =
              drag !== null && drag.over === songs.length && index === songs.length - 1 && from !== songs.length - 1;
            const className = [
              'song',
              song.id === selectedId ? 'selected' : '',
              song.id === mashupSongId ? 'mashup' : '',
              drag?.id === song.id ? 'dragging' : '',
              showBefore ? 'drop-before' : '',
              showAfter ? 'drop-after' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
            <li key={song.id} id={`song-${song.id}`} className={className}>
              <button
                type="button"
                className="song-handle"
                aria-label={`Flytta ${song.title}`}
                title="Dra för att ändra ordning"
                onPointerDown={(event) => beginDrag(event, song.id)}
                onPointerMove={moveDrag}
                onPointerUp={(event) => endDrag(event, true)}
                onPointerCancel={(event) => endDrag(event, false)}
              >
                {index + 1}
              </button>
              <button
                type="button"
                className="primary song-play"
                disabled={song.status !== 'ready'}
                aria-label={`Spela ${song.title}`}
                title="Spela"
                onClick={() => onPlay(song.id)}
              >
                <svg className="play-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 5.5v13l11-6.5-11-6.5z" />
                </svg>
              </button>
              <button type="button" className="song-main" onClick={() => onSelect(song.id)}>
                <span className="song-name">{song.title}</span>
                {(song.status !== 'ready' || ownMix.has(song.id)) && (
                  <span className={song.status === 'error' ? 'song-status error' : 'song-status'}>
                    {song.status !== 'ready' && statusText(song)}
                    {ownMix.has(song.id) && <span className="song-badge">Egen mix</span>}
                  </span>
                )}
                {song.status === 'separating' && <progress value={song.progress} max={1} />}
              </button>
              <div className="song-actions">
                <button
                  type="button"
                  aria-label={`Radera ${song.title}`}
                  title="Radera låten"
                  onClick={() => void remove(song)}
                >
                  ×
                </button>
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
