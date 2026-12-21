import { CSSProperties, useEffect, useRef, useState } from 'react';
import { Song } from './api';
import { Listen, MasterSlider, Presets, SoundControls } from './mix-controls';
import { Quiz, formatTime } from './use-quiz';

function statusText(song: Song): string {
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
      return 'Klar';
  }
}

/** Quizet på scen, en låt i taget. Titeln är dold tills den visas. */
export function ShowView({ quiz, onAdmin }: { quiz: Quiz; onAdmin: () => void }) {
  const { sets, setId, activeSet, songsInSet, selectedId, session, playing, getPosition } = quiz;
  const { mashupSongId, mashupBusy } = quiz;
  const [drawer, setDrawer] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const ringRef = useRef<HTMLButtonElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);

  const list = songsInSet ?? [];
  const ready = list.filter((song) => song.status === 'ready');
  const mashing = mashupSongId !== null || mashupBusy;
  const current = list.find((song) => song.id === (mashupSongId ?? selectedId)) ?? ready[0] ?? null;
  const index = current ? list.indexOf(current) : -1;
  const readyIndex = current ? ready.indexOf(current) : -1;
  const previous = readyIndex > 0 ? ready[readyIndex - 1] : null;
  const next = readyIndex >= 0 ? (ready[readyIndex + 1] ?? null) : null;
  const region =
    current && session?.songId === current.id
      ? session.region
      : (activeSet?.songs.find((entry) => entry.songId === current?.id)?.region ?? null);
  const loading = quiz.load.status === 'loading' && current?.id === selectedId;
  const [shownId, setShownId] = useState(current?.id);
  if (shownId !== current?.id) {
    setShownId(current?.id);
    setRevealed(false);
  }

  // Ringen och klockan följer uppspelningen varje bildruta utan att rendera om vyn.
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const position = getPosition();
      const progress =
        position !== null && region ? (position - region.start) / (region.end - region.start) : 0;
      ringRef.current?.style.setProperty('--progress', String(progress));
      if (clockRef.current) {
        clockRef.current.textContent = formatTime(position ?? region?.start ?? 0);
      }
      if (position !== null) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [getPosition, region]);

  useEffect(() => {
    if (!drawer) return;
    drawerRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer]);

  const onRing = () => {
    if (mashing) quiz.toggleMashup();
    else if (playing || (current?.id === selectedId && quiz.ready)) quiz.togglePlay();
    else if (current) quiz.playSong(current.id);
  };

  const ownMix = session?.songId === current?.id && session?.settings != null;

  return (
    <div className="show">
      <header className="show-top">
        <button type="button" className="pill ghost" onClick={onAdmin}>
          Admin
        </button>
        <select
          aria-label="Set"
          value={setId ?? ''}
          disabled={!sets || sets.length === 0}
          onChange={(event) => quiz.setSetId(event.target.value)}
        >
          {sets?.map((quizSet) => (
            <option key={quizSet.id} value={quizSet.id}>
              {quizSet.name}
            </option>
          ))}
        </select>
        {list.length > 0 && (
          <span className="show-count">
            Låt {index + 1} / {list.length}
          </span>
        )}
        <button
          type="button"
          className="pill ghost"
          aria-expanded={drawer}
          aria-controls="show-drawer"
          disabled={!activeSet}
          onClick={() => setDrawer(!drawer)}
        >
          ⚙ Finjustera
        </button>
      </header>

      <div className="show-main" inert={drawer}>
        {quiz.serverError && <p className="error">{quiz.serverError}</p>}
        {songsInSet === null ? (
          <p className="hint">Hämtar låtlistan.</p>
        ) : list.length === 0 ? (
          <p className="hint">Inga låtar i setet.</p>
        ) : (
          <>
            <div className="stage">
              <button
                type="button"
                className="nav"
                aria-label="Föregående låt"
                disabled={!previous || mashing}
                onClick={() => previous && quiz.setSelectedId(previous.id)}
              >
                ‹
              </button>
              <div className="stage-center">
                <button
                  type="button"
                  ref={ringRef}
                  className="ring"
                  style={{ '--progress': 0 } as CSSProperties}
                  aria-label={playing || mashing ? 'Pausa' : 'Spela'}
                  disabled={!mashing && ready.length === 0}
                  onClick={onRing}
                >
                  <span>{loading ? '…' : playing || mashing ? '❚❚' : '▶'}</span>
                </button>
                <p className="show-time">
                  {mashing ? (
                    mashupBusy && !mashupSongId ? (
                      'Förbereder mashupen'
                    ) : (
                      `Mashup · låt ${index + 1}`
                    )
                  ) : (
                    <>
                      <span ref={clockRef} />
                      {region && ` · klipp ${formatTime(region.start)}–${formatTime(region.end)}`}
                    </>
                  )}
                </p>
                {current && (
                  <button
                    type="button"
                    className={revealed ? 'answer shown' : 'answer'}
                    onClick={() => setRevealed(!revealed)}
                  >
                    {revealed ? current.title : 'Tryck för att visa svaret'}
                  </button>
                )}
              </div>
              <button
                type="button"
                className="nav"
                aria-label="Nästa låt"
                disabled={!next || mashing}
                onClick={() => next && quiz.setSelectedId(next.id)}
              >
                ›
              </button>
            </div>

            <section className="show-difficulty" aria-label="Svårighet">
              <Presets settings={quiz.setMix} onChange={quiz.changeSetMix} />
              <MasterSlider value={quiz.master} onChange={quiz.setMaster} />
              {ownMix && <p className="hint">Den här låten har en egen mix.</p>}
            </section>

            <nav className="strip" aria-label="Låtar">
              {list.map((song, position) => (
                <button
                  key={song.id}
                  type="button"
                  className={song === current ? 'on' : undefined}
                  disabled={song.status !== 'ready' || mashing}
                  title={statusText(song)}
                  aria-label={`Låt ${position + 1}, ${statusText(song)}`}
                  onClick={() => quiz.setSelectedId(song.id)}
                >
                  {position + 1}
                </button>
              ))}
            </nav>

            <div className="tools">
              <button
                type="button"
                className="pill"
                onClick={quiz.toggleMashup}
                disabled={ready.length === 0 && !mashing}
              >
                {mashing ? 'Stoppa mashup' : 'Mashup'}
              </button>
              <button
                type="button"
                className="pill"
                onClick={quiz.startPreload}
                disabled={quiz.preloadDisabled}
              >
                {quiz.preloadLabel}
              </button>
              {quiz.preloadProgress && (
                <progress value={quiz.preloadProgress.done} max={quiz.preloadProgress.total} />
              )}
              {quiz.preloadError && <p className="error">{quiz.preloadError}</p>}
              {quiz.mashupError && <p className="error">{quiz.mashupError}</p>}
            </div>
          </>
        )}
      </div>

      {drawer && (
        <aside
          className="drawer"
          id="show-drawer"
          role="dialog"
          aria-label="Finjustera"
          tabIndex={-1}
          ref={drawerRef}
        >
          <div className="drawer-bar">
            <h2>{ownMix ? 'Låtens egen mix' : 'Ljud för hela setet'}</h2>
            <button type="button" className="pill" onClick={() => setDrawer(false)}>
              Stäng
            </button>
          </div>
          <SoundControls quiz={quiz} own>
            <Listen quiz={quiz} />
          </SoundControls>
          {quiz.saveError && <p className="error">{quiz.saveError}</p>}
        </aside>
      )}
    </div>
  );
}
