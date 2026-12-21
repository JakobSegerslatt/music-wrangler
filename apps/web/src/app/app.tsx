import { useEffect, useState } from 'react';
import { MasterSlider, MixControls } from './mix-controls';
import { SongPanel } from './song-panel';
import { QuizView } from './quiz-view';
import { Waveform } from './waveform';
import { MIN_CLIP_SECONDS, useQuiz } from './use-quiz';

export function App() {
  const {
    songs,
    sets,
    setId,
    setSetId,
    serverError,
    activeSet,
    songsInSet,
    selectedId,
    setSelectedId,
    selected,
    selectedReady,
    editorTab,
    setEditorTab,
    load,
    session,
    update,
    ready,
    playing,
    original,
    setOriginal,
    master,
    setMaster,
    setMix,
    ambience,
    activeAmbience,
    crowdUnavailable,
    changeSetMix,
    changeSetAmbience,
    saveError,
    exporting,
    exportError,
    exportClip,
    mashupSongId,
    mashupBusy,
    mashupError,
    toggleMashup,
    preloadLabel,
    preloadDisabled,
    preloadProgress,
    preloadError,
    startPreload,
    playSong,
    togglePlay,
    getPosition,
    reload,
    reloadSets,
    reorder,
  } = useQuiz();
  const [narrow, setNarrow] = useState(
    () => window.matchMedia('(max-width: 800px)').matches,
  );
  const [quizMode, setQuizMode] = useState(narrow);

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
        onChanged={reload}
        onSetsChanged={reloadSets}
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
        onReorder={reorder}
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
