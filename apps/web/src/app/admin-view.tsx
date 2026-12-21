import {
  FormEvent,
  PointerEvent,
  Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  QuizSet,
  Song,
  addFromFile,
  addFromLink,
  addSongToSet,
  createSet,
  deleteSet,
  deleteSong,
  importSpotifyPlaylist,
  isSpotifyPlaylist,
  renameSet,
  spotifyStatus,
} from './api';
import { MasterSlider, SetTools, SoundControls } from './mix-controls';
import { NARROW, goBack, navigate, rememberSpotifyReturn, useRoute } from './route';
import {
  MIN_CLIP_SECONDS,
  Quiz,
  errorMessage,
  formatTime,
  statusText,
} from './use-quiz';
import { Waveform } from './waveform';

/** Index där låten ska skjutas in. Listans längd betyder sist. */
function insertionIndex(list: HTMLOListElement, clientY: number): number {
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

export function AdminView({
  quiz,
  onShow,
}: {
  quiz: Quiz;
  onShow: () => void;
}) {
  const { activeSet, songsInSet, selectedId, mashupSongId, mashupBusy } = quiz;
  const { song: openSongId } = useRoute();
  const inspectorRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!mashupSongId) return;
    navigate({ song: mashupSongId }, 'replace');
    inspectorRef.current?.scrollTo({ top: 0 });
  }, [mashupSongId]);
  // Spelar man en annan låt medan en är öppen visar inspektören den. Adressen följer med.
  useEffect(() => {
    if (openSongId && selectedId && selectedId !== openSongId) {
      navigate({ song: selectedId }, 'replace');
    }
  }, [openSongId, selectedId]);

  // En öppen låt som raderas stängs, så att bakåt inte leder till samma vy en gång till.
  const openSongGone =
    openSongId !== null && songsInSet !== null && !songsInSet.some((song) => song.id === openSongId);
  useEffect(() => {
    if (openSongGone) goBack({ song: null }, 'replace');
  }, [openSongGone]);

  // Tillbaka från Show står allt där det stod.
  useLayoutEffect(() => {
    if (savedScroll) {
      window.scrollTo(0, savedScroll.window);
      document.querySelectorAll<HTMLElement>('.admin > *').forEach((pane, index) => {
        pane.scrollTop = savedScroll?.panes[index] ?? 0;
      });
    }
    return () => {
      savedScroll = {
        window: window.scrollY,
        panes: [...document.querySelectorAll<HTMLElement>('.admin > *')].map((pane) => pane.scrollTop),
      };
    };
  }, []);

  // På smal skärm ligger inspektören under listan. Stängs låten kommer man tillbaka till dess rad,
  // också med bakåt. Mashupen öppnar låtar själv och ska inte flytta sidan.
  const previousOpen = useRef(openSongId);
  useEffect(() => {
    const previous = previousOpen.current;
    previousOpen.current = openSongId;
    if (previous && !openSongId) {
      const narrow = window.matchMedia(NARROW).matches;
      document
        .getElementById(`song-${previous}`)
        ?.scrollIntoView({ block: narrow ? 'center' : 'nearest' });
    } else if (!previous && openSongId && openSongId !== mashupSongId) {
      inspectorRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [openSongId, mashupSongId]);

  const openSong = (id: string) => {
    navigate({ song: id }, openSongId ? 'replace' : 'push');
    inspectorRef.current?.scrollIntoView({ behavior: 'smooth' });
  };
  const mashupIndex =
    songsInSet?.findIndex((song) => song.id === mashupSongId) ?? -1;

  return (
    <div className="admin">
      <SetRail quiz={quiz} />
      <main className="pane setlist">
        <header className="setlist-head">
          {activeSet ? (
            <SetName
              key={`${activeSet.id}:${activeSet.name}`}
              quizSet={activeSet}
              quiz={quiz}
            />
          ) : (
            <h1>Musikquiz</h1>
          )}
          <button type="button" className="cta" onClick={onShow}>
            ▶ Starta quiz
          </button>
        </header>
        {quiz.serverError && <p className="error">{quiz.serverError}</p>}
        {songsInSet && songsInSet.length > 0 && (
          <SetTools quiz={quiz}>
            {mashupBusy && !mashupSongId && (
              <p className="hint">Förbereder mashupen.</p>
            )}
            {mashupIndex >= 0 && (
              <p className="hint">
                Mashup spelar {mashupIndex + 1}. {songsInSet[mashupIndex].title}
              </p>
            )}
          </SetTools>
        )}
        <AddSong quiz={quiz} />
        <Setlist quiz={quiz} onOpen={openSong} />
      </main>
      <Inspector
        quiz={quiz}
        open={openSongId !== null}
        ref={inspectorRef}
      />
    </div>
  );
}

let savedScroll: { window: number; panes: number[] } | null = null;

function SetRail({ quiz }: { quiz: Quiz }) {
  const { sets, setId, activeSet } = quiz;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const name = draft?.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      const quizSet = await createSet(name);
      setDraft(null);
      quiz.reloadSets(quizSet.id);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!activeSet) return;
    if (
      !window.confirm(
        `Ta bort spellistan "${activeSet.name}"? Låtarna och ljudfilerna finns kvar.`,
      )
    )
      return;
    setError(null);
    try {
      await deleteSet(activeSet.id);
      quiz.reloadSets();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <nav className="rail" aria-label="Spellistor">
      <h2>Spellistor</h2>
      {sets?.map((quizSet) => (
        <button
          key={quizSet.id}
          type="button"
          className={quizSet.id === setId ? 'rail-set on' : 'rail-set'}
          aria-current={quizSet.id === setId}
          onClick={() => quiz.setSetId(quizSet.id)}
        >
          <b>{quizSet.name}</b>
          <small>{quizSet.songs.length} låtar</small>
        </button>
      ))}
      {draft === null ? (
        <button type="button" className="rail-new" onClick={() => setDraft('')}>
          + Ny spellista
        </button>
      ) : (
        <form className="rail-form" onSubmit={create}>
          <input
            type="text"
            placeholder="Namn på spellistan"
            aria-label="Namn på spellistan"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="submit"
            className="pill"
            disabled={busy || !draft.trim()}
          >
            Skapa
          </button>
          <button type="button" className="pill" onClick={() => setDraft(null)}>
            Avbryt
          </button>
        </form>
      )}
      {activeSet && (
        <button
          type="button"
          className="link danger"
          onClick={() => void remove()}
        >
          Ta bort spellistan
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </nav>
  );
}

function SetName({ quizSet, quiz }: { quizSet: QuizSet; quiz: Quiz }) {
  const [error, setError] = useState<string | null>(null);

  const save = (input: HTMLInputElement) => {
    const name = input.value.trim();
    if (!name || name === quizSet.name) {
      input.value = quizSet.name;
      return;
    }
    setError(null);
    renameSet(quizSet.id, name)
      .then(() => quiz.reloadSets())
      .catch((cause) => {
        input.value = quizSet.name;
        setError(errorMessage(cause));
      });
  };

  return (
    <div className="set-name">
      <input
        type="text"
        aria-label="Spellistans namn"
        defaultValue={quizSet.name}
        onBlur={(event) => save(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.currentTarget.value = quizSet.name;
            event.currentTarget.blur();
          }
        }}
      />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

let knownSpotify: { configured: boolean; connected: boolean } | null = null;

function AddSong({ quiz }: { quiz: Quiz }) {
  const { sets, setId, activeSet } = quiz;
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [spotify, setSpotify] = useState(knownSpotify);
  // Utan svaret från förra gången hoppar listan ner när det kommer, och Admin hamnar inte där man var.
  useEffect(() => {
    knownSpotify = spotify;
  }, [spotify]);
  const fileInput = useRef<HTMLInputElement>(null);
  const empty = activeSet !== null && quiz.songsInSet?.length === 0;
  const elsewhere = (quiz.songs ?? []).filter(
    (song) => !activeSet?.songs.some((entry) => entry.songId === song.id),
  );

  useEffect(() => {
    let cancelled = false;
    spotifyStatus()
      .then((status) => {
        if (!cancelled)
          setSpotify({
            configured: status.configured,
            connected: status.connected,
          });
      })
      .catch(() => {
        if (!cancelled) setSpotify(null);
      });
    const params = new URLSearchParams(window.location.search);
    const spotifyResult = params.get('spotify');
    if (spotifyResult === 'connected') {
      setSpotify({ configured: true, connected: true });
    } else if (spotifyResult === 'error') {
      setError(params.get('message') || 'Spotify-inloggningen misslyckades.');
    }
    if (spotifyResult) {
      params.delete('spotify');
      params.delete('message');
      const query = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}`,
      );
    }
    return () => {
      cancelled = true;
    };
  }, []);

  /** request ger låten som ska väljas när listan har hämtats om. */
  const run = (request: Promise<string>) => {
    setBusy(true);
    setError(null);
    request
      .then((selectId) => quiz.reload(selectId))
      .catch((cause) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  };

  const submitLink = (event: FormEvent) => {
    event.preventDefault();
    const url = link.trim();
    const spotifyPlaylist = isSpotifyPlaylist(url);
    if (!url || (!spotifyPlaylist && !setId)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    if (spotifyPlaylist) {
      importSpotifyPlaylist(url)
        .then((result) => {
          setLink('');
          setNotice(
            `Skapade spellistan "${result.name}" med ${result.added} låtar.`,
          );
          quiz.reloadSets(result.setId);
        })
        .catch((cause) => {
          const message = errorMessage(cause);
          setError(message);
          if (/koppla spotify/i.test(message)) {
            setSpotify((current) =>
              current
                ? { ...current, connected: false }
                : { configured: true, connected: false },
            );
          }
        })
        .finally(() => setBusy(false));
      return;
    }
    // Länken står kvar om det misslyckas, så att man kan försöka igen.
    if (setId)
      run(
        addFromLink(url, setId).then((song) => {
          setLink('');
          return song.id;
        }),
      );
  };

  const connect = spotify?.configured && !spotify.connected && (
    <a className="spotify-connect" href="/api/spotify/login" onClick={rememberSpotifyReturn}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="12" />
        <path d="M6 9.2c4-1.2 8.6-.8 12 1.2M6.7 12.6c3.3-.9 7-.6 9.9 1.1M7.4 15.8c2.6-.7 5.4-.4 7.7.9" />
      </svg>
      Koppla Spotify
    </a>
  );

  return (
    <>
      <form className="add" onSubmit={submitLink}>
        <div className="add-row">
          <input
            type="url"
            aria-label="Lägg till en låt"
            placeholder="Klistra in YouTube-länk eller Spotify-spellista"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            disabled={busy || !setId}
          />
          <button
            type="submit"
            className="pill"
            disabled={
              busy || !link.trim() || (!setId && !isSpotifyPlaylist(link))
            }
          >
            Lägg till
          </button>
          <button
            type="button"
            className="link"
            disabled={busy || !setId}
            onClick={() => fileInput.current?.click()}
          >
            eller ladda upp en fil
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="audio/*,video/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file && setId)
                run(addFromFile(file, setId).then((song) => song.id));
            }}
          />
        </div>
        {elsewhere.length > 0 && setId && (
          <select
            aria-label="Lägg till en låt som redan finns"
            value=""
            disabled={busy}
            onChange={(event) => {
              const songId = event.target.value;
              if (songId) run(addSongToSet(setId, songId).then(() => songId));
            }}
          >
            <option value="">+ Lägg till en låt från biblioteket</option>
            {elsewhere.map((song) => (
              <option key={song.id} value={song.id}>
                {song.title}
              </option>
            ))}
          </select>
        )}
        {!empty && connect}
        {spotify?.connected && (
          <p className="hint">
            Spotify är kopplat. Klistra in en länk till en spellista på Spotify så blir den en ny spellista här.
          </p>
        )}
        {notice && <p className="hint">{notice}</p>}
        {!setId && sets && (
          <p className="hint">Skapa en spellista innan du lägger till låtar.</p>
        )}
        {error && <p className="error">{error}</p>}
      </form>
      {empty && (
        <div className="empty-set">
          <p>Inga låtar i spellistan.</p>
          {connect}
        </div>
      )}
    </>
  );
}

function Setlist({
  quiz,
  onOpen,
}: {
  quiz: Quiz;
  onOpen: (id: string) => void;
}) {
  const { songsInSet: songs, activeSet, selectedId, mashupSongId } = quiz;
  const listRef = useRef<HTMLOListElement>(null);
  const draggingId = useRef<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!mashupSongId) return;
    document
      .getElementById(`song-${mashupSongId}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [mashupSongId]);

  if (songs === null) return null;
  if (songs.length === 0) return null;

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0 || !listRef.current || songs.length < 2) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingId.current = id;
    setDrag({ id, over: insertionIndex(listRef.current, event.clientY) });
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const list = listRef.current;
    if (!draggingId.current || !list) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    // Rulla när pekaren närmar sig kanten. På smal skärm rullar hela sidan.
    const pane = list.closest<HTMLElement>('.pane');
    if (pane) {
      const rect = pane.getBoundingClientRect();
      const top = Math.max(rect.top, 0);
      const bottom = Math.min(rect.bottom, window.innerHeight);
      const edge = 56;
      const step =
        event.clientY < top + edge
          ? -16
          : event.clientY > bottom - edge
            ? 16
            : 0;
      if (step) {
        pane.scrollTop += step;
        window.scrollBy(0, step);
      }
    }
    const over = insertionIndex(list, event.clientY);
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
    if (over === null) return;
    const next = movedIds(
      songs.map((song) => song.id),
      id,
      over,
    );
    if (!next) return;
    setError(null);
    void quiz
      .reorder(next)
      .catch((cause) =>
        setError(
          cause instanceof Error
            ? cause.message
            : 'Ordningen kunde inte sparas.',
        ),
      );
  };

  const remove = async (song: Song) => {
    if (!window.confirm(`Radera "${song.title}" och ljudfilerna?`)) return;
    try {
      await deleteSong(song.id);
      quiz.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const from = drag ? songs.findIndex((item) => item.id === drag.id) : -1;
  return (
    <>
      {error && <p className="error">{error}</p>}
      <ol className={drag ? 'songs reordering' : 'songs'} ref={listRef}>
        {songs.map((song, index) => {
          const setup = activeSet?.songs.find(
            (entry) => entry.songId === song.id,
          );
          const region =
            quiz.session?.songId === song.id
              ? quiz.session.region
              : (setup?.region ?? null);
          const showBefore =
            drag !== null &&
            drag.over === index &&
            index !== from &&
            index !== from + 1;
          const showAfter =
            drag !== null &&
            drag.over === songs.length &&
            index === songs.length - 1 &&
            from !== songs.length - 1;
          const className = [
            'song',
            song.id === selectedId ? 'on' : '',
            song.id === mashupSongId ? 'mashup' : '',
            drag?.id === song.id ? 'dragging' : '',
            showBefore ? 'drop-before' : '',
            showAfter ? 'drop-after' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const playingThis = song.id === selectedId && quiz.playing;
          return (
            <li key={song.id} id={`song-${song.id}`} className={className}>
              <button
                type="button"
                className="handle"
                aria-label={`Flytta ${song.title}`}
                title="Dra för att ändra ordning"
                onPointerDown={(event) => beginDrag(event, song.id)}
                onPointerMove={moveDrag}
                onPointerUp={(event) => endDrag(event, true)}
                onPointerCancel={(event) => endDrag(event, false)}
              >
                <span className="grip">⠿</span>
                {index + 1}
              </button>
              <button
                type="button"
                className="play sm"
                disabled={song.status !== 'ready'}
                aria-label={
                  playingThis ? `Pausa ${song.title}` : `Spela ${song.title}`
                }
                onClick={() =>
                  playingThis ? quiz.togglePlay() : quiz.playSong(song.id)
                }
              >
                {playingThis ? '❚❚' : '▶'}
              </button>
              <button
                type="button"
                className="song-main"
                onClick={() => onOpen(song.id)}
              >
                <span className="song-name">{song.title}</span>
                {song.status !== 'ready' && (
                  <span
                    className={
                      song.status === 'error'
                        ? 'song-status error'
                        : 'song-status'
                    }
                  >
                    {statusText(song)}
                  </span>
                )}
                {song.status === 'separating' && (
                  <progress value={song.progress} max={1} />
                )}
              </button>
              {setup?.settings && <span className="chip-tag">Egen mix</span>}
              {song.status === 'ready' && region && (
                <span className="mono">
                  {formatTime(region.start)}–{formatTime(region.end)}
                </span>
              )}
              <button
                type="button"
                className="remove"
                aria-label={`Radera ${song.title}`}
                title="Radera låten"
                onClick={() => void remove(song)}
              >
                ×
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Inspector({
  quiz,
  open,
  ref,
}: {
  quiz: Quiz;
  open: boolean;
  ref: Ref<HTMLElement>;
}) {
  const { activeSet, selected, load, session, saveError } = quiz;
  const songOpen = activeSet !== null && selected !== null && open;
  const editing = songOpen && load.status === 'ready' && session !== null;
  return (
    <aside className="pane inspector" ref={ref}>
      {!activeSet && <p className="hint">Skapa en spellista för att komma igång.</p>}
      {songOpen && (
        <>
          <div className="song-head">
            <h2>
              {selected.title}
              {quiz.mashupSongId === selected.id && (
                <span className="chip-tag">Spelas nu</span>
              )}
            </h2>
            {editing && <SongMenu quiz={quiz} />}
          </div>
          {!quiz.selectedReady && (
            <p className="hint">
              {selected.status === 'error'
                ? `Det gick inte att förbereda låten. ${selected.error ?? ''}`
                : 'Låten förbereds. Den går att öppna när spåren är klara.'}
            </p>
          )}
          {load.status === 'loading' && <p className="hint">Laddar spåren.</p>}
          {load.status === 'error' && (
            <p className="error">
              Spåren gick inte att ladda. {load.message}{' '}
              <button type="button" className="link" onClick={quiz.retryLoad}>
                Försök igen
              </button>
            </p>
          )}
          {load.status === 'ready' && session && (
            <SongEditor
              quiz={quiz}
              duration={load.duration}
              peaks={load.peaks}
            />
          )}
        </>
      )}
      {activeSet && !songOpen && (
        <p className="hint empty-inspector">Välj en låt för att ställa in klipp och ljud.</p>
      )}
      {songOpen && (
        <>
          <hr className="divider" />
          <SoundControls quiz={quiz} own={false}>
            {!editing && <MasterSlider value={quiz.master} onChange={quiz.setMaster} />}
          </SoundControls>
        </>
      )}
      {saveError && <p className="error">{saveError}</p>}
    </aside>
  );
}

function SongMenu({ quiz }: { quiz: Quiz }) {
  const menu = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        className="icon-button"
        popoverTarget="song-menu"
        aria-label="Fler val"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          menu.current?.style.setProperty('top', `${rect.bottom + 4}px`);
          menu.current?.style.setProperty('right', `${window.innerWidth - rect.right}px`);
        }}
      >
        ⋮
      </button>
      <div ref={menu} id="song-menu" popover="auto" className="menu" role="menu">
        <button
          type="button"
          role="menuitem"
          disabled={quiz.exporting}
          onClick={() => {
            menu.current?.hidePopover();
            void quiz.exportClip();
          }}
        >
          {quiz.exporting ? 'Exporterar' : 'Exportera till mp3'}
        </button>
      </div>
    </>
  );
}

function SongEditor({
  quiz,
  duration,
  peaks,
}: {
  quiz: Quiz;
  duration: number;
  peaks: Float32Array;
}) {
  const { session, selected, update, playing } = quiz;
  if (!session || !selected) return null;
  const { region } = session;
  return (
    <>
      <div className="clip-row">
        <button
          type="button"
          className="play"
          onClick={quiz.togglePlay}
          aria-label={playing ? 'Pausa' : 'Spela'}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <span className="mono">
          {formatTime(region.start)}–{formatTime(region.end)} av{' '}
          {formatTime(duration)}
        </span>
      </div>
      <Waveform
        peaks={peaks}
        duration={duration}
        region={region}
        onRegionChange={(next) => update({ region: next })}
        getPosition={quiz.getPosition}
      />
      <p className="hint">Dra i vågformen för att markera klippet.</p>
      <div className="transport">
        <label className="field">
          Start (s)
          <input
            type="number"
            min={0}
            max={duration - MIN_CLIP_SECONDS}
            step={0.5}
            value={Number(region.start.toFixed(1))}
            onChange={(event) => {
              const length = region.end - region.start;
              const start = Math.max(
                0,
                Math.min(
                  Number(event.target.value),
                  duration - MIN_CLIP_SECONDS,
                ),
              );
              update({
                region: { start, end: Math.min(start + length, duration) },
              });
            }}
          />
        </label>
        <label className="field">
          Längd (s)
          <span className="length-row">
            <input
              type="number"
              min={MIN_CLIP_SECONDS}
              max={duration - region.start}
              step={0.5}
              value={Number((region.end - region.start).toFixed(1))}
              onChange={(event) => {
                const length = Math.max(
                  MIN_CLIP_SECONDS,
                  Number(event.target.value),
                );
                update({
                  region: {
                    start: region.start,
                    end: Math.min(region.start + length, duration),
                  },
                });
              }}
            />
            <button
              type="button"
              className="pill"
              aria-label="Lägg till 10 sekunder"
              title="Lägg till 10 sekunder"
              disabled={duration - region.end < 0.05}
              onClick={() =>
                update({
                  region: {
                    start: region.start,
                    end: Math.min(region.end + 10, duration),
                  },
                })
              }
            >
              + 10s
            </button>
          </span>
        </label>
      </div>
      <MasterSlider value={quiz.master} onChange={quiz.setMaster} />
      <label className="check">
        <input
          type="checkbox"
          checked={session.settings !== null}
          onChange={(event) => {
            if (event.target.checked) {
              update({
                settings: quiz.setMix,
                ambience:
                  quiz.activeSet?.ambience ?? quiz.activeAmbience?.name ?? null,
              });
            } else {
              update({ settings: null, ambience: null });
            }
          }}
        />
        Egen mix för den här låten
      </label>
      {session.settings && <SoundControls quiz={quiz} own />}
      {quiz.exportError && (
        <p className="error">Exporten misslyckades. {quiz.exportError}</p>
      )}
    </>
  );
}
