import { ReactNode, useEffect, useRef, useState } from 'react';
import { QuizSet, Song } from './api';

interface QuizViewProps {
  sets: QuizSet[] | null;
  setId: string | null;
  songs: Song[] | null;
  selectedId: string | null;
  playing: boolean;
  /** Spåren för den valda låten är laddade och kan spelas direkt. */
  canPlay: boolean;
  loading: boolean;
  serverError: string | null;
  mashupSongId: string | null;
  mashupBusy: boolean;
  mashupError: string | null;
  onSelectSet: (id: string) => void;
  onPlay: (id: string) => void;
  onTogglePlay: () => void;
  onMashup: () => void;
  onEdit: () => void;
  /** Ljudreglagen. Null när inget set är valt. */
  settings: ReactNode | null;
  /** Mixstyrka, synlig i spelmenyn utan att öppna inställningarna. */
  masterSlider: ReactNode;
  preloadLabel: string;
  preloadDisabled: boolean;
  preloadProgress: { done: number; total: number } | null;
  preloadError: string | null;
  onPreload: () => void;
}

function statusText(song: Song): string | null {
  switch (song.status) {
    case 'queued':
      return 'Väntar';
    case 'downloading':
      return 'Hämtar';
    case 'separating':
      return `${Math.round(song.progress * 100)} %`;
    case 'error':
      return 'Fel';
    case 'ready':
      return null;
  }
}

function PlayIcon() {
  return (
    <svg className="play-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5v13l11-6.5-11-6.5z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}

/** Enkel vy för att köra quizet på en telefon. */
export function QuizView({
  sets,
  setId,
  songs,
  selectedId,
  playing,
  canPlay,
  loading,
  serverError,
  mashupSongId,
  mashupBusy,
  mashupError,
  onSelectSet,
  onPlay,
  onTogglePlay,
  onMashup,
  onEdit,
  settings,
  masterSlider,
  preloadLabel,
  preloadDisabled,
  preloadProgress,
  preloadError,
  onPreload,
}: QuizViewProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const list = songs ?? [];
  const ready = list.filter((song) => song.status === 'ready');
  const activeId = mashupSongId ?? selectedId;
  const activeIndex = ready.findIndex((song) => song.id === activeId);
  const previous = activeIndex > 0 ? ready[activeIndex - 1] : null;
  const next =
    activeIndex >= 0 && activeIndex < ready.length - 1
      ? ready[activeIndex + 1]
      : activeIndex < 0
        ? ready[0] ?? null
        : null;
  const active = list.find((song) => song.id === activeId) ?? null;
  const mashing = mashupSongId !== null || mashupBusy;

  useEffect(() => {
    if (!activeId) return;
    document.getElementById(`quiz-${activeId}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  useEffect(() => {
    if (!settingsOpen) return;
    sheetRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);

  const onCenter = () => {
    if (mashing) {
      onMashup();
      return;
    }
    if (playing || (selectedId && canPlay)) {
      onTogglePlay();
      return;
    }
    const id = selectedId ?? ready[0]?.id;
    if (id) onPlay(id);
  };

  const now = mashing
    ? mashupBusy && !mashupSongId
      ? 'Förbereder mashupen'
      : active
        ? `Mashup · ${active.title}`
        : 'Mashup'
    : loading
      ? active
        ? `Laddar ${active.title}`
        : 'Laddar'
      : active
        ? active.title
        : 'Välj en låt';

  return (
    <div className="quiz">
      <header className="quiz-top">
        <div className="quiz-top-row">
          <h1>Musikquiz</h1>
          <button type="button" className="quiet" onClick={onEdit}>
            Redigera
          </button>
        </div>
        {sets && sets.length > 1 && (
          <label className="field">
            Set
            <select value={setId ?? ''} onChange={(event) => onSelectSet(event.target.value)}>
              {sets.map((quizSet) => (
                <option key={quizSet.id} value={quizSet.id}>
                  {quizSet.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {sets && sets.length === 1 && <p className="quiz-set">{sets[0].name}</p>}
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
        <button type="button" onClick={onMashup} disabled={ready.length === 0 && !mashing}>
          {mashing ? 'Stoppa mashup' : 'Mashup'}
        </button>
        {mashupError && <p className="error">{mashupError}</p>}
      </header>
      <div className="quiz-body">
        <div className="quiz-scroll" inert={settingsOpen}>
          {serverError && <p className="error quiz-error">{serverError}</p>}
          {songs === null ? (
            <p className="placeholder quiz-empty">Hämtar låtlistan.</p>
          ) : list.length === 0 ? (
            <p className="placeholder quiz-empty">Inga låtar i setet.</p>
          ) : (
            <ul className="quiz-list">
              {list.map((song, index) => {
                const current = song.id === activeId;
                const live = current && (playing || mashupSongId === song.id);
                return (
                  <li key={song.id} id={`quiz-${song.id}`}>
                    <button
                      type="button"
                      className={current ? 'quiz-song current' : 'quiz-song'}
                      disabled={song.status !== 'ready'}
                      onClick={() => onPlay(song.id)}
                    >
                      <span className="quiz-num">{index + 1}</span>
                      <span className="quiz-title">
                        {song.title}
                        {statusText(song) && (
                          <span className="quiz-status">{statusText(song)}</span>
                        )}
                      </span>
                      {live && <span className="now-playing">Spelas</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {settingsOpen && settings && (
          <div
            className="quiz-sheet"
            id="quiz-settings"
            role="dialog"
            aria-label="Inställningar"
            tabIndex={-1}
            ref={sheetRef}
          >
            <div className="quiz-sheet-bar">
              <h2>Inställningar</h2>
              <button type="button" onClick={() => setSettingsOpen(false)}>
                Stäng
              </button>
            </div>
            <div className="quiz-sheet-body">{settings}</div>
          </div>
        )}
      </div>
      <footer className="quiz-dock">
        <div className="quiz-now-row">
          <p className="quiz-now">{now}</p>
          <button
            type="button"
            className="quiz-settings"
            aria-expanded={settingsOpen}
            aria-controls="quiz-settings"
            disabled={settings == null}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            Ljud
          </button>
        </div>
        {masterSlider}
        <div className="quiz-transport">
          <button
            type="button"
            className="quiz-skip"
            aria-label="Föregående låt"
            title="Föregående låt"
            disabled={!previous || mashing}
            onClick={() => previous && onPlay(previous.id)}
          >
            ‹
          </button>
          <button
            type="button"
            className="primary play-toggle quiz-play"
            aria-label={playing || mashing ? 'Pausa' : 'Spela'}
            title={playing || mashing ? 'Pausa' : 'Spela'}
            disabled={!mashing && ready.length === 0}
            onClick={onCenter}
          >
            {playing || mashing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            className="quiz-skip"
            aria-label="Nästa låt"
            title="Nästa låt"
            disabled={!next || mashing}
            onClick={() => next && onPlay(next.id)}
          >
            ›
          </button>
        </div>
      </footer>
    </div>
  );
}
