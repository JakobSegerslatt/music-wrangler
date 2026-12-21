import { CSSProperties, useEffect, useRef, useState } from 'react';
import { MasterSlider, OriginalCheck, Presets, SetTools, SoundControls } from './mix-controls';
import { goBack, navigate, useRoute } from './route';
import { Waveform } from './waveform';
import { Quiz, formatTime, statusText } from './use-quiz';

/** Quizet på scen, en låt i taget. Titeln är dold tills den visas. */
export function ShowView({ quiz, onAdmin }: { quiz: Quiz; onAdmin: () => void }) {
  const { sets, setId, activeSet, songsInSet, selectedId, session, playing, getPosition } = quiz;
  const { mashupSongId, mashupBusy, mashing } = quiz;
  const { song: routeSong, drawer } = useRoute();
  const closeDrawer = () => goBack({ drawer: false }, 'replace');
  const [revealed, setRevealed] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const ringRef = useRef<HTMLButtonElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);

  const list = songsInSet ?? [];
  const ready = list.filter((song) => song.status === 'ready');
  const current = ready.find((song) => song.id === (mashupSongId ?? selectedId)) ?? ready[0] ?? null;
  const index = current ? list.indexOf(current) : -1;
  const readyIndex = current ? ready.indexOf(current) : -1;
  const previous = readyIndex > 0 ? ready[readyIndex - 1] : null;
  const next = readyIndex >= 0 ? (ready[readyIndex + 1] ?? null) : null;
  const region =
    current && session?.songId === current.id
      ? session.region
      : (activeSet?.songs.find((entry) => entry.songId === current?.id)?.region ?? null);
  const wave =
    !mashing && quiz.load.status === 'ready' && session?.songId === current?.id ? quiz.load : null;
  const loading = quiz.load.status === 'loading' && current?.id === selectedId;
  const loadError =
    quiz.load.status === 'error' && current?.id === selectedId ? quiz.load.message : null;
  const [shownId, setShownId] = useState(current?.id);
  if (shownId !== current?.id) {
    setShownId(current?.id);
    setRevealed(false);
  }

  // Under uppspelning följer ringen och klockan varje bildruta utan att rendera om vyn.
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const position = getPosition();
      const progress =
        position !== null && region ? (position - region.start) / (region.end - region.start) : 0;
      ringRef.current?.style.setProperty('--progress', String(progress));
      if (position !== null && clockRef.current) {
        clockRef.current.textContent = formatTime(position);
      }
      if (position !== null) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [getPosition, region]);

  // Scenen visar en färdig låt. Adressen följer med, och därmed valet, så att den laddas och kan spelas direkt.
  const currentId = current?.id;
  useEffect(() => {
    if (currentId && currentId !== routeSong) navigate({ song: currentId }, 'replace');
  }, [currentId, routeSong]);

  useEffect(() => {
    if (!drawer) return;
    drawerRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') goBack({ drawer: false }, 'replace');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer]);

  const onRing = () => {
    if (mashing) quiz.toggleMashup();
    else if (playing || (current?.id === selectedId && quiz.ready)) quiz.togglePlay();
    else if (current) quiz.playSong(current.id);
  };

  return (
    <div className="show">
      <header className="show-top">
        <button type="button" className="pill ghost" onClick={onAdmin}>
          Admin
        </button>
        <select
          aria-label="Spellista"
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
        {current && (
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
          onClick={() => (drawer ? closeDrawer() : navigate({ drawer: true }, 'push'))}
        >
          ⚙ Finjustera
        </button>
      </header>

      <div className="show-main" inert={drawer}>
        {quiz.serverError && <p className="error">{quiz.serverError}</p>}
        {songsInSet === null ? (
          !quiz.serverError && <p className="hint">Hämtar låtlistan.</p>
        ) : !activeSet ? (
          <p className="hint">Det finns ingen spellista. Skapa en under Admin.</p>
        ) : list.length === 0 ? (
          <p className="hint">Inga låtar i spellistan. Lägg till dem under Admin.</p>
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
                {wave && session ? (
                  <Waveform
                    peaks={wave.peaks}
                    duration={wave.duration}
                    region={session.region}
                    getPosition={getPosition}
                  />
                ) : (
                  <p className="show-time">
                    {mashing ? (
                      mashupBusy && !mashupSongId ? (
                        'Förbereder mashupen'
                      ) : current ? (
                        `Mashup · låt ${index + 1}`
                      ) : (
                        'Mashup'
                      )
                    ) : (
                      <>
                        <span ref={clockRef}>{playing ? '' : formatTime(region?.start ?? 0)}</span>
                        {region && ` · klipp ${formatTime(region.start)}–${formatTime(region.end)}`}
                      </>
                    )}
                  </p>
                )}
                {ready.length === 0 && <p className="hint">Ingen låt är klar att spela än.</p>}
                {loadError && (
                  <p className="error">
                    Spåren gick inte att ladda. {loadError}{' '}
                    <button type="button" className="link" onClick={quiz.retryLoad}>
                      Försök igen
                    </button>
                  </p>
                )}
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

            <section
              className={quiz.original ? 'show-difficulty dimmed' : 'show-difficulty'}
              aria-label="Svårighet"
              inert={quiz.original}
            >
              <Presets settings={quiz.mix} onChange={quiz.changeMix} />
              <MasterSlider value={quiz.master} onChange={quiz.setMaster} />
            </section>
            {quiz.original && (
              <p className="hint">Originalet spelas. Stäng av det under Finjustera.</p>
            )}
            {quiz.ownMix && <p className="hint">Den här låten har en egen mix.</p>}
            {quiz.saveError && <p className="error">{quiz.saveError}</p>}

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

            <SetTools quiz={quiz} />
          </>
        )}
      </div>

      {drawer && (
        <aside
          className="drawer"
          id="show-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Finjustera"
          tabIndex={-1}
          ref={drawerRef}
        >
          <div className="drawer-bar">
            <h2>{quiz.ownMix ? 'Låtens egen mix' : 'Ljud för hela spellistan'}</h2>
            <button type="button" className="pill" onClick={closeDrawer}>
              Stäng
            </button>
          </div>
          <SoundControls quiz={quiz} own fineOnly>
            <OriginalCheck quiz={quiz} />
          </SoundControls>
          {quiz.saveError && <p className="error">{quiz.saveError}</p>}
        </aside>
      )}
    </div>
  );
}
