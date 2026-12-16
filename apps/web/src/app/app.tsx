import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PLAY_FADE_IN_SECONDS, Player, computePeaks } from '../audio/engine';
import { Mashup, MashupTrack, mashupSpan } from '../audio/mashup';
import {
  DEFAULT_CLIP_SECONDS,
  MixSettings,
  ORIGINAL,
  PRESETS,
  Region,
  blendSettings,
} from '../audio/settings';
import { encodeWav, normalizePeak } from '../audio/wav';
import {
  Ambience,
  QuizSet,
  Song,
  SongSetup,
  convertToMp3,
  fetchAudio,
  listAmbience,
  listSets,
  listSongs,
  reorderSet,
  saveSetSound,
  saveSongSetup,
} from './api';
import { decodeStems, preloadSong, songStored } from './stem-cache';
import { MasterSlider, MixControls } from './mix-controls';
import { SongPanel } from './song-panel';
import { QuizView } from './quiz-view';
import { Waveform } from './waveform';

const player = new Player(ORIGINAL);

const WAVEFORM_BINS = 4000;
const MIN_CLIP_SECONDS = 1;
/** Exporterade klipp toppar på -1 dBFS, så att alla klipp får ungefär samma nivå. */
const EXPORT_PEAK = 0.89;

const SET_KEY = 'musikquiz:set';
const MASTER_KEY = 'musikquiz:master';
const songKey = (id: string) => `musikquiz:song:${id}`;
const BEER_TENT = PRESETS.find((preset) => preset.id === 'beer-tent')!.settings;

/** Behåller varje låts inställningar och lägger dem i den angivna ordningen. */
function applySongOrder(quizSet: QuizSet, songIds: string[]): QuizSet {
  const byId = new Map(quizSet.songs.map((song) => [song.songId, song]));
  const ordered = songIds.flatMap((id) => {
    const song = byId.get(id);
    return song ? [song] : [];
  });
  const rest = quizSet.songs.filter((song) => !songIds.includes(song.songId));
  return { ...quizSet, songs: [...ordered, ...rest] };
}

/** Klipp och eventuell egen mix för en låt. Null-ljud betyder setets ljud. */
interface Session {
  songId: string;
  settings: MixSettings | null;
  region: Region;
  /** Filnamn för exporten. Null betyder låtens titel. */
  clipName: string | null;
  /** Eget publikljud. Null betyder setets ljud. */
  ambience: string | null;
}

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; peaks: Float32Array; duration: number };

function readMaster(): number {
  try {
    const raw = localStorage.getItem(MASTER_KEY);
    if (raw == null) return 1;
    const value = Number(raw);
    if (!Number.isFinite(value)) return 1;
    return Math.min(1, Math.max(0, value));
  } catch {
    return 1;
  }
}

function readStored<T>(key: string): Partial<T> | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function asSettings(value: Partial<MixSettings> | null | undefined): MixSettings | null {
  if (!value) return null;
  const settings = { ...ORIGINAL };
  let found = false;
  for (const key of Object.keys(ORIGINAL) as (keyof MixSettings)[]) {
    const number = value[key];
    if (typeof number === 'number' && Number.isFinite(number)) {
      settings[key] = number;
      found = true;
    }
  }
  return found ? settings : null;
}

function restoreSession(songId: string, duration: number, setup?: SongSetup): Session {
  // Äldre klipplängd kan ligga kvar i webbläsaren om servern inte har någon.
  const stored = setup?.region ? null : readStored<Session>(songKey(songId));
  const region = setup?.region ?? stored?.region ?? {
    start: 0,
    end: Math.min(DEFAULT_CLIP_SECONDS, duration),
  };
  return {
    songId,
    settings: asSettings(setup?.settings),
    region: {
      start: Math.min(region.start, Math.max(0, duration - MIN_CLIP_SECONDS)),
      end: Math.min(Math.max(region.end, region.start + MIN_CLIP_SECONDS), duration),
    },
    clipName: setup?.clipName ?? stored?.clipName ?? null,
    ambience: setup?.ambience ?? null,
  };
}

function toSetup(session: Session): SongSetup {
  return {
    songId: session.songId,
    settings: session.settings,
    region: session.region,
    clipName: session.clipName,
    ambience: session.ambience,
  };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function toFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'klipp';
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function App() {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [sets, setSets] = useState<QuizSet[] | null>(null);
  const [setId, setSetId] = useState<string | null>(() => localStorage.getItem(SET_KEY));
  const [serverError, setServerError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Högerkolumnen visar antingen setets ljud eller den valda låten. */
  const [editorTab, setEditorTab] = useState<'set' | 'song'>('set');
  const [load, setLoad] = useState<LoadState>({ status: 'idle' });
  const [session, setSession] = useState<Session | null>(null);
  const [playing, setPlaying] = useState(false);
  const [original, setOriginal] = useState(false);
  /** 0–1. Hur mycket av mixen som hörs. Sparad bara i den här webbläsaren. */
  const [master, setMaster] = useState(readMaster);
  const [ambience, setAmbience] = useState<Ambience[]>([]);
  const [crowdLoaded, setCrowdLoaded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mashupSongId, setMashupSongId] = useState<string | null>(null);
  const [mashupBusy, setMashupBusy] = useState(false);
  const [mashupError, setMashupError] = useState<string | null>(null);
  const [preloading, setPreloading] = useState(false);
  const [cachedCount, setCachedCount] = useState(0);
  const [cacheKnown, setCacheKnown] = useState(false);
  const [preloadError, setPreloadError] = useState<string | null>(null);
  const [seenReadyKey, setSeenReadyKey] = useState('');
  const preloadGeneration = useRef(0);
  const [narrow, setNarrow] = useState(
    () => window.matchMedia('(max-width: 800px)').matches,
  );
  const [quizMode, setQuizMode] = useState(narrow);
  const mashupRef = useRef<Mashup | null>(null);
  const mashupSetRef = useRef(setId);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 800px)');
    const update = () => {
      setNarrow(query.matches);
      if (query.matches) setQuizMode(true);
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const sessionRef = useRef(session);
  const setIdRef = useRef(setId);
  const saveChain = useRef(Promise.resolve());
  const pendingOrder = useRef<{ setId: string; songIds: string[]; token: number } | null>(null);
  const orderToken = useRef(0);
  const pendingSound = useRef<{
    setId: string;
    settings: MixSettings | null;
    ambience: string | null;
    token: number;
  } | null>(null);
  const soundToken = useRef(0);
  const soundTimer = useRef<number | null>(null);
  sessionRef.current = session;
  setIdRef.current = setId;

  const refresh = useCallback(async () => {
    try {
      const [nextSongs, nextSets] = await Promise.all([listSongs(), listSets()]);
      setSongs(nextSongs);
      // Behåll osparade ändringar för låten som är öppen, och en ordning som inte hunnit sparas.
      const editing = sessionRef.current;
      const openSetId = setIdRef.current;
      const pending = pendingOrder.current;
      setSets((current) =>
        nextSets.map((quizSet) => {
          let next =
            pending?.setId === quizSet.id ? applySongOrder(quizSet, pending.songIds) : quizSet;
          const sound = pendingSound.current;
          if (sound?.setId === quizSet.id) {
            next = { ...next, settings: sound.settings, ambience: sound.ambience };
          }
          if (!current || !editing || quizSet.id !== openSetId) return next;
          const local = current.find((item) => item.id === openSetId);
          const localSong = local?.songs.find((song) => song.songId === editing.songId);
          if (!localSong || !next.songs.some((song) => song.songId === editing.songId)) return next;
          return {
            ...next,
            songs: next.songs.map((song) => (song.songId === editing.songId ? localSong : song)),
          };
        }),
      );
      setServerError(null);
    } catch {
      setServerError('Får ingen kontakt med servern. Är den startad?');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Fråga servern regelbundet så länge någon låt bearbetas, eller servern inte svarar.
  const waiting =
    serverError !== null ||
    (songs ?? []).some((song) => song.status !== 'ready' && song.status !== 'error');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  const activeSet = sets?.find((quizSet) => quizSet.id === setId) ?? null;
  const songsInSet = sets
    ? (activeSet?.songs.flatMap((entry) => {
        const song = songs?.find((item) => item.id === entry.songId);
        return song ? [song] : [];
      }) ?? [])
    : null;
  const readyKey = (songsInSet ?? [])
    .filter((song) => song.status === 'ready')
    .map((song) => song.id)
    .join('\n');
  if (seenReadyKey !== readyKey) {
    setSeenReadyKey(readyKey);
    if (!preloading) {
      setCachedCount(0);
      setCacheKnown(false);
    }
  }
  const readyTotal = readyKey === '' ? 0 : readyKey.split('\n').length;
  const preloadLabel = preloading
    ? `Laddar ${Math.min(cachedCount + 1, readyTotal)} av ${readyTotal}`
    : cacheKnown && readyTotal > 0 && cachedCount >= readyTotal
      ? 'Alla låtar är inladdade'
      : cacheKnown && cachedCount > 0
        ? `Ladda in låtar (${cachedCount} av ${readyTotal})`
        : 'Ladda in låtar';
  const preloadDisabled =
    preloading || readyTotal === 0 || (cacheKnown && cachedCount >= readyTotal);
  const preloadProgress = preloading ? { done: cachedCount, total: readyTotal } : null;
  const selected = songsInSet?.find((song) => song.id === selectedId) ?? null;
  const selectedReady = selected?.status === 'ready';
  // Första låten som öppnas visas på Låten. Byte mellan låtar lämnar fliken ifred.
  const openSongId = selected?.id ?? null;
  const previousSongId = useRef<string | null>(null);
  useEffect(() => {
    if (!previousSongId.current && openSongId) setEditorTab('song');
    previousSongId.current = openSongId;
  }, [openSongId]);
  // Mashupen byter låt själv. Högerpanelen följer med så man ser den som spelas.
  useEffect(() => {
    if (!mashupSongId) return;
    setSelectedId(mashupSongId);
    setEditorTab('song');
    document.querySelector('.editor')?.scrollTo({ top: 0 });
  }, [mashupSongId]);
  const setsRef = useRef(sets);
  setsRef.current = sets;

  useEffect(() => {
    if (!sets) return;
    if (setId && sets.some((quizSet) => quizSet.id === setId)) return;
    setSetId(sets[0]?.id ?? null);
  }, [sets, setId]);

  useEffect(() => {
    localStorage.setItem(MASTER_KEY, String(master));
  }, [master]);

  useEffect(() => {
    if (setId) localStorage.setItem(SET_KEY, setId);
    preloadGeneration.current += 1;
    setPreloading(false);
    setPreloadError(null);
    if (mashupSetRef.current === setId) return;
    mashupSetRef.current = setId;
    mashupRef.current?.stop();
    setMashupSongId(null);
    setMashupBusy(false);
  }, [setId]);

  useEffect(() => {
    if (preloading) return;
    const ids = readyKey ? readyKey.split('\n') : [];
    let cancelled = false;
    void Promise.all(ids.map((id) => songStored(id)))
      .then((flags) => {
        if (cancelled) return;
        setCachedCount(flags.filter(Boolean).length);
        setCacheKnown(true);
      })
      .catch(() => {
        if (!cancelled) setCacheKnown(true);
      });
    return () => {
      cancelled = true;
    };
  }, [readyKey, preloading]);

  const startPreload = () => {
    const songs = (songsInSet ?? []).filter((song) => song.status === 'ready');
    if (songs.length === 0 || preloading) return;
    const generation = ++preloadGeneration.current;
    setPreloading(true);
    setPreloadError(null);
    setCachedCount(0);
    void (async () => {
      try {
        let done = 0;
        for (const song of songs) {
          if (preloadGeneration.current !== generation) return;
          await preloadSong(song.id);
          done += 1;
          if (preloadGeneration.current !== generation) return;
          setCachedCount(done);
        }
        if (preloadGeneration.current === generation) setPreloading(false);
      } catch (cause) {
        if (preloadGeneration.current !== generation) return;
        setPreloadError(errorMessage(cause));
        setPreloading(false);
      }
    })();
  };

  // Hämta och avkoda de fyra spåren när en färdig låt väljs.
  useEffect(() => {
    setPlaying(false);
    setOriginal(false);
    setSession(null);
    setExportError(null);
    if (!selectedId || !selectedReady || !setId) {
      setLoad({ status: 'idle' });
      return;
    }
    const setup = setsRef.current
      ?.find((quizSet) => quizSet.id === setId)
      ?.songs.find((song) => song.songId === selectedId);
    if (setsRef.current && !setup) {
      setLoad({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setLoad({ status: 'loading' });
    (async () => {
      const buffers = await decodeStems(player.ctx, selectedId);
      if (cancelled) return;
      const duration = buffers.vocals.duration;
      player.setBuffers(buffers);
      setSession(restoreSession(selectedId, duration, setup));
      setLoad({
        status: 'ready',
        peaks: computePeaks(buffers, WAVEFORM_BINS),
        duration,
      });
    })().catch((cause) => {
      if (!cancelled) setLoad({ status: 'error', message: errorMessage(cause) });
    });
    return () => {
      cancelled = true;
      player.setBuffers(null);
    };
  }, [selectedId, selectedReady, setId]);

  const setMix = useMemo(
    () => asSettings(activeSet?.settings) ?? BEER_TENT,
    [activeSet?.settings],
  );
  const heardSettings = session?.settings ?? setMix;
  /** Kryssrutan för original vinner över reglaget. */
  const heardAmount = original ? 0 : master;
  const region = session?.region;
  useEffect(() => {
    if (region) player.setRegion(region);
  }, [region]);
  useEffect(() => {
    if (session) player.setSettings(blendSettings(heardSettings, heardAmount));
  }, [session, heardSettings, heardAmount]);
  useEffect(() => {
    mashupRef.current?.setMaster(heardAmount);
  }, [heardAmount]);
  useEffect(() => {
    if (!session || !setId) return;
    const snapshot = session;
    const id = setId;
    setSets((current) =>
      current?.map((quizSet) =>
        quizSet.id === id
          ? {
              ...quizSet,
              songs: quizSet.songs.map((song) =>
                song.songId === snapshot.songId ? toSetup(snapshot) : song,
              ),
            }
          : quizSet,
      ) ?? current,
    );
    const persist = () => {
      saveChain.current = saveChain.current.then(() =>
        saveSongSetup(id, snapshot.songId, toSetup(snapshot))
          .then(() => setSaveError(null))
          .catch((cause) => {
            const message = cause instanceof Error ? cause.message : '';
            if (!message.includes('finns inte i setet')) {
              setSaveError('Inställningarna kunde inte sparas.');
            }
          }),
      );
    };
    const handle = window.setTimeout(() => void persist(), 400);
    // Spara direkt om man byter låt innan väntetiden har gått.
    return () => {
      window.clearTimeout(handle);
      void persist();
    };
  }, [session, setId]);

  const queueSetSound = (
    id: string,
    settings: MixSettings | null,
    ambienceName: string | null,
  ) => {
    const token = ++soundToken.current;
    pendingSound.current = { setId: id, settings, ambience: ambienceName, token };
    if (soundTimer.current !== null) window.clearTimeout(soundTimer.current);
    soundTimer.current = window.setTimeout(() => {
      soundTimer.current = null;
      const draft = pendingSound.current;
      if (!draft || draft.token !== token) return;
      saveChain.current = saveChain.current.then(() =>
        saveSetSound(draft.setId, { settings: draft.settings, ambience: draft.ambience })
          .then(() => {
            if (pendingSound.current?.token === token) pendingSound.current = null;
            setSaveError(null);
          })
          .catch(() => {
            if (pendingSound.current?.token === token) pendingSound.current = null;
            setSaveError('Inställningarna kunde inte sparas.');
            void refresh();
          }),
      );
    }, 400);
  };

  const changeSetMix = (next: MixSettings) => {
    const id = setIdRef.current;
    if (!id) return;
    const ambienceName = setsRef.current?.find((quizSet) => quizSet.id === id)?.ambience ?? null;
    setSets(
      (current) =>
        current?.map((quizSet) => (quizSet.id === id ? { ...quizSet, settings: next } : quizSet)) ??
        current,
    );
    queueSetSound(id, next, ambienceName);
  };

  const changeSetAmbience = (name: string) => {
    const id = setIdRef.current;
    if (!id) return;
    const currentMix =
      asSettings(setsRef.current?.find((quizSet) => quizSet.id === id)?.settings) ?? BEER_TENT;
    setSets(
      (current) =>
        current?.map((quizSet) =>
          quizSet.id === id ? { ...quizSet, settings: currentMix, ambience: name } : quizSet,
        ) ?? current,
    );
    queueSetSound(id, currentMix, name);
  };

  useEffect(() => {
    listAmbience()
      .then(setAmbience)
      .catch(() => setAmbience([]));
  }, []);

  const heardAmbienceName = (session?.settings ? session.ambience : null) ?? activeSet?.ambience ?? null;
  const activeAmbience =
    ambience.find((item) => item.name === heardAmbienceName) ?? ambience[0] ?? null;
  const ambienceUrl = activeAmbience?.url ?? null;
  useEffect(() => {
    setCrowdLoaded(false);
    player.setCrowd(null);
    if (!ambienceUrl) return;
    let cancelled = false;
    fetchAudio(ambienceUrl)
      .then((data) => player.ctx.decodeAudioData(data))
      .then((buffer) => {
        if (cancelled) return;
        player.setCrowd(buffer);
        setCrowdLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ambienceUrl]);

  const ready = load.status === 'ready' && session !== null;
  const autoplayId = useRef<string | null>(null);

  const playSong = (id: string) => {
    mashupRef.current?.stop();
    setMashupSongId(null);
    setMashupBusy(false);
    if (id === selectedId && ready && session?.songId === id) {
      autoplayId.current = null;
      void player.play(PLAY_FADE_IN_SECONDS);
      setPlaying(true);
      return;
    }
    autoplayId.current = id;
    setSelectedId(id);
  };

  useEffect(() => {
    if (!ready || session?.songId !== selectedId || autoplayId.current !== selectedId) return;
    autoplayId.current = null;
    void player.play(PLAY_FADE_IN_SECONDS);
    setPlaying(true);
  }, [ready, selectedId, session]);

  const togglePlay = useCallback(() => {
    mashupRef.current?.stop();
    setMashupSongId(null);
    setMashupBusy(false);
    if (playing) player.stop();
    else void player.play(PLAY_FADE_IN_SECONDS);
    setPlaying(!playing);
  }, [playing]);

  const toggleMashup = () => {
    const engine = mashupRef.current ?? new Mashup();
    mashupRef.current = engine;
    engine.setMaster(heardAmount);
    if (mashupSongId || mashupBusy) {
      engine.stop();
      setMashupSongId(null);
      setMashupBusy(false);
      return;
    }
    const tracks: MashupTrack[] = [];
    for (const song of songsInSet ?? []) {
      if (song.status !== 'ready' || !song.duration || !activeSet) continue;
      const setup = activeSet.songs.find((entry) => entry.songId === song.id);
      const settings = asSettings(setup?.settings) ?? setMix;
      const region = mashupSpan(setup?.region ?? null, song.duration, settings.speed);
      if (!region) continue;
      const ambienceName = (setup?.settings ? setup.ambience : null) ?? activeSet.ambience;
      const ambienceUrl =
        ambience.find((item) => item.name === ambienceName)?.url ?? ambience[0]?.url ?? null;
      tracks.push({ songId: song.id, settings, region, ambienceUrl });
    }
    if (tracks.length === 0) {
      setMashupError('Inga färdiga låtar att spela.');
      return;
    }
    player.stop();
    setPlaying(false);
    setMashupError(null);
    setMashupBusy(true);
    void engine
      .start(tracks, {
        onSong: (songId) => {
          setMashupBusy(false);
          setMashupSongId(songId);
        },
        loadStems: (songId) => decodeStems(engine.ctx, songId),
        loadCrowd: async (url) => engine.ctx.decodeAudioData(await fetchAudio(url)),
      })
      .catch((cause) => {
        setMashupError(errorMessage(cause));
        setMashupSongId(null);
        setMashupBusy(false);
      });
  };

  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      // Mellanslag i ett textfält eller på en knapp ska göra det vanliga.
      const target = event.target as HTMLElement;
      if (target.closest('input:not([type=range]), button, select, textarea')) return;
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ready, togglePlay]);

  const getPosition = useCallback(() => (playing ? player.position : null), [playing]);

  const update = (changes: Partial<Session>) =>
    setSession((current) => (current ? { ...current, ...changes } : current));

  const exportClip = async () => {
    if (!session || !selected) return;
    setExporting(true);
    setExportError(null);
    try {
      const rendered = await player.render(session.settings ?? setMix);
      normalizePeak(rendered, EXPORT_PEAK);
      const mp3 = await convertToMp3(encodeWav(rendered));
      download(mp3, `${toFileName(session.clipName ?? selected.title)}.mp3`);
    } catch (cause) {
      setExportError(errorMessage(cause));
    } finally {
      setExporting(false);
    }
  };

  const crowdUnavailable =
    ambience.length === 0
      ? 'Inget publikljud hittades'
      : crowdLoaded
        ? null
        : 'Laddar publikljudet';

  return narrow && quizMode ? (
    <QuizView
      sets={sets}
      setId={setId}
      songs={songsInSet}
      selectedId={selectedId}
      playing={playing}
      canPlay={ready}
      loading={load.status === 'loading'}
      serverError={serverError}
      mashupSongId={mashupSongId}
      mashupBusy={mashupBusy}
      mashupError={mashupError}
      onSelectSet={setSetId}
      onPlay={playSong}
      onTogglePlay={togglePlay}
      onMashup={toggleMashup}
      onEdit={() => setQuizMode(false)}
      preloadLabel={preloadLabel}
      preloadDisabled={preloadDisabled}
      preloadProgress={preloadProgress}
      preloadError={preloadError}
      onPreload={startPreload}
      masterSlider={<MasterSlider value={master} onChange={setMaster} />}
      settings={
        activeSet ? (
          <>
            <MasterSlider value={master} onChange={setMaster} />
            {original && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={original}
                  onChange={(event) => setOriginal(event.target.checked)}
                />
                Lyssna på originalet
              </label>
            )}
            <section className={original ? 'sound dimmed' : 'sound'} inert={original}>
              <p className="hint">
                {session?.settings
                  ? 'Bara den här låten. De andra låtarna behåller setets ljud.'
                  : 'Gäller alla låtar som inte har en egen mix.'}
              </p>
              <MixControls
                settings={session?.settings ?? setMix}
                onChange={(next) => {
                  if (session?.settings) update({ settings: next });
                  else changeSetMix(next);
                }}
                crowdUnavailable={crowdUnavailable}
              />
              {ambience.length > 1 && (
                <label className="field ambience">
                  Publikljud
                  <select
                    value={
                      session?.settings
                        ? (session.ambience ?? activeSet.ambience ?? activeAmbience?.name ?? '')
                        : (activeSet.ambience ?? ambience[0]?.name ?? '')
                    }
                    onChange={(event) => {
                      const name = event.target.value;
                      if (session?.settings) update({ ambience: name });
                      else changeSetAmbience(name);
                    }}
                  >
                    {ambience.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>
            {saveError && <p className="error">{saveError}</p>}
          </>
        ) : null
      }
    />
  ) : (
    <div className={narrow ? 'app editing' : 'app'}>
      {narrow && (
        <button type="button" className="quiz-return" onClick={() => setQuizMode(true)}>
          Till quizet
        </button>
      )}
      <SongPanel
        songs={songsInSet}
        library={songs}
        sets={sets}
        setId={setId}
        selectedId={selectedId}
        onSelectSet={setSetId}
        onSelect={setSelectedId}
        onChanged={(selectId) => {
          void refresh().then(() => {
            if (selectId) setSelectedId(selectId);
          });
        }}
        onSetsChanged={(selectSetId) => {
          void refresh().then(() => {
            if (selectSetId) setSetId(selectSetId);
          });
        }}
        mashupSongId={mashupSongId}
        mashupBusy={mashupBusy}
        mashupError={mashupError}
        onMashup={toggleMashup}
        onPlay={playSong}
        preloadLabel={preloadLabel}
        preloadDisabled={preloadDisabled}
        preloadProgress={preloadProgress}
        preloadError={preloadError}
        onPreload={startPreload}
        onReorder={(songIds) => {
          const id = setIdRef.current;
          if (!id) return Promise.resolve();
          const token = ++orderToken.current;
          pendingOrder.current = { setId: id, songIds, token };
          setSets(
            (current) =>
              current?.map((quizSet) =>
                quizSet.id === id ? applySongOrder(quizSet, songIds) : quizSet,
              ) ?? current,
          );
          return reorderSet(id, songIds)
            .then(() => {
              if (pendingOrder.current?.token === token) pendingOrder.current = null;
            })
            .catch((cause) => {
              if (pendingOrder.current?.token === token) pendingOrder.current = null;
              void refresh();
              throw cause;
            });
        }}
      />
      <div className="stage">
        {activeSet && (
          <div className="editor-tabs" role="tablist" aria-label="Redigeraren">
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === 'set'}
              onClick={() => setEditorTab('set')}
            >
              Setet
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === 'song'}
              onClick={() => setEditorTab('song')}
            >
              Låten
            </button>
          </div>
        )}
        <main className="editor">
          {serverError && <p className="error">{serverError}</p>}
          {activeSet && editorTab === 'set' && (
            <section className={original ? 'sound dimmed' : 'sound'} inert={original}>
              <h2>Ljud för setet</h2>
              <p className="hint">Gäller alla låtar som inte har en egen mix.</p>
              <MixControls
                settings={setMix}
                onChange={changeSetMix}
                crowdUnavailable={crowdUnavailable}
              />
              {ambience.length > 1 && (
                <label className="field ambience">
                  Publikljud
                  <select
                    value={activeSet.ambience ?? ambience[0]?.name ?? ''}
                    onChange={(event) => changeSetAmbience(event.target.value)}
                  >
                    {ambience.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>
          )}
          {(!activeSet || editorTab === 'song') && (
            <>
              {songsInSet && !selected && (
                <p className="placeholder">
                  {songsInSet.length === 0
                    ? 'Lägg till en låt eller välj en i listan.'
                    : 'Välj en låt i listan för att ändra klipp och egen mix.'}
                </p>
              )}
              {selected && !selectedReady && (
                <p className="placeholder">
                  {selected.status === 'error'
                    ? `Det gick inte att förbereda "${selected.title}". ${selected.error ?? ''}`
                    : `"${selected.title}" förbereds. Den går att öppna när spåren är klara.`}
                </p>
              )}
              {load.status === 'loading' && <p className="placeholder">Laddar spåren.</p>}
              {load.status === 'error' && (
                <p className="error">Spåren gick inte att ladda. {load.message}</p>
              )}
              {selected && load.status === 'ready' && session && (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={session.settings !== null}
                      onChange={(event) => {
                        if (event.target.checked) {
                          update({
                            settings: setMix,
                            ambience: activeSet?.ambience ?? activeAmbience?.name ?? null,
                          });
                        } else {
                          update({ settings: null, ambience: null });
                        }
                      }}
                    />
                    Egen mix för den här låten
                  </label>
                  {session.settings && (
                    <div className={original ? 'own-sound dimmed' : 'own-sound'} inert={original}>
                      <p className="hint">
                        Bara den här låten. De andra låtarna behåller setets ljud.
                      </p>
                      <MixControls
                        settings={session.settings}
                        onChange={(next) => update({ settings: next })}
                        crowdUnavailable={crowdUnavailable}
                      />
                      {ambience.length > 1 && (
                        <label className="field ambience">
                          Publikljud
                          <select
                            value={
                              session.ambience ?? activeSet?.ambience ?? activeAmbience?.name ?? ''
                            }
                            onChange={(event) => update({ ambience: event.target.value })}
                          >
                            {ambience.map((item) => (
                              <option key={item.name} value={item.name}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  )}

                  <div className="export">
                    <label className="field grow">
                      Filnamn
                      <input
                        type="text"
                        value={session.clipName ?? selected.title}
                        onChange={(event) => update({ clipName: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="primary"
                      disabled={exporting}
                      onClick={exportClip}
                    >
                      {exporting ? 'Exporterar' : 'Exportera mp3'}
                    </button>
                  </div>
                  {exportError && <p className="error">Exporten misslyckades. {exportError}</p>}
                </>
              )}
            </>
          )}
          {saveError && <p className="error">{saveError}</p>}
        </main>
        <footer
          className={
            mashupSongId && mashupSongId === selectedId ? 'player playing-mashup' : 'player'
          }
        >
          {(mashupSongId || mashupBusy) && (
            <p className="player-mashup">
              {mashupBusy && !mashupSongId
                ? 'Förbereder mashupen.'
                : `Mashup spelar ${
                    songsInSet?.find((song) => song.id === mashupSongId)?.title ?? 'en låt'
                  }.`}
            </p>
          )}
          {selected && load.status === 'ready' && session ? (
            <>
              <div className="player-bar">
                <h2>
                  {selected.title}
                  {mashupSongId === selected.id && <span className="now-playing">Spelas nu</span>}
                </h2>
                <button
                  type="button"
                  className="primary play-toggle"
                  onClick={togglePlay}
                  aria-label={playing ? 'Pausa' : 'Spela'}
                  title={playing ? 'Pausa' : 'Spela'}
                >
                  {playing ? (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1" />
                      <rect x="14" y="5" width="4" height="14" rx="1" />
                    </svg>
                  ) : (
                    <svg className="play-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M8 5.5v13l11-6.5-11-6.5z" />
                    </svg>
                  )}
                </button>
                <MasterSlider value={master} onChange={setMaster} />
                <label className="check">
                  <input
                    type="checkbox"
                    checked={original}
                    onChange={(event) => setOriginal(event.target.checked)}
                  />
                  Lyssna på originalet
                </label>
              </div>
              <p className="hint">Dra i vågformen för att markera klippet.</p>
              <div className="transport">
                <label className="field">
                  Start (s)
                  <input
                    type="number"
                    min={0}
                    max={load.duration - MIN_CLIP_SECONDS}
                    step={0.5}
                    value={Number(session.region.start.toFixed(1))}
                    onChange={(event) => {
                      const length = session.region.end - session.region.start;
                      const start = Math.max(
                        0,
                        Math.min(Number(event.target.value), load.duration - MIN_CLIP_SECONDS),
                      );
                      update({
                        region: { start, end: Math.min(start + length, load.duration) },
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
                      max={load.duration - session.region.start}
                      step={0.5}
                      value={Number((session.region.end - session.region.start).toFixed(1))}
                      onChange={(event) => {
                        const length = Math.max(MIN_CLIP_SECONDS, Number(event.target.value));
                        update({
                          region: {
                            start: session.region.start,
                            end: Math.min(session.region.start + length, load.duration),
                          },
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="length-plus"
                      aria-label="Lägg till 10 sekunder"
                      title="Lägg till 10 sekunder"
                      disabled={load.duration - session.region.end < 0.05}
                      onClick={() =>
                        update({
                          region: {
                            start: session.region.start,
                            end: Math.min(session.region.end + 10, load.duration),
                          },
                        })
                      }
                    >
                      + 10s
                    </button>
                  </span>
                </label>
              </div>
              <Waveform
                peaks={load.peaks}
                duration={load.duration}
                region={session.region}
                onRegionChange={(next) => update({ region: next })}
                getPosition={getPosition}
              />
            </>
          ) : (
            <>
              <MasterSlider value={master} onChange={setMaster} />
              <p className="player-idle">
                {selected
                  ? load.status === 'loading'
                    ? `Laddar "${selected.title}".`
                    : load.status === 'error'
                      ? `Spåren för "${selected.title}" gick inte att ladda.`
                      : `"${selected.title}" är inte redo att spelas.`
                  : 'Välj en låt för att spela klippet.'}
              </p>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

export default App;
