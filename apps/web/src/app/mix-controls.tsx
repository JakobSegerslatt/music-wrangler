import { ReactNode, useState } from 'react';
import { MixSettings, ORIGINAL, PRESETS } from '../audio/settings';
import type { Quiz } from './use-quiz';

interface SliderSpec {
  key: keyof MixSettings;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  hint?: string;
}

const percent = (value: number) => `${Math.round(value * 100)} %`;
const decibel = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)} dB`;

const GROUPS: { title: string; sliders: SliderSpec[] }[] = [
  {
    title: 'Spår',
    sliders: [
      { key: 'vocals', label: 'Sång', min: 0, max: 1, step: 0.01, format: percent },
      { key: 'drums', label: 'Trummor', min: 0, max: 1, step: 0.01, format: percent },
      { key: 'bass', label: 'Bas', min: 0, max: 1, step: 0.01, format: percent },
      { key: 'other', label: 'Övrigt', min: 0, max: 1, step: 0.01, format: percent },
    ],
  },
  {
    title: 'Klang',
    sliders: [
      { key: 'bassDb', label: 'Bas', min: -12, max: 18, step: 1, format: decibel },
      { key: 'trebleDb', label: 'Diskant', min: -24, max: 12, step: 1, format: decibel },
      {
        key: 'muffle',
        label: 'Dovt',
        min: 0,
        max: 1,
        step: 0.01,
        format: percent,
        hint: 'Som musik genom en vägg',
      },
      {
        key: 'tinny',
        label: 'Burkig högtalare',
        min: 0,
        max: 1,
        step: 0.01,
        format: percent,
        hint: 'Mono, ingen botten och lite sprucket',
      },
    ],
  },
  {
    title: 'Rum',
    sliders: [
      { key: 'reverb', label: 'Eko', min: 0, max: 1, step: 0.01, format: percent },
      {
        key: 'roomSeconds',
        label: 'Ekots längd',
        min: 0.3,
        max: 5,
        step: 0.1,
        format: (value) => `${value.toFixed(1).replace('.', ',')} s`,
      },
      {
        key: 'crowd',
        label: 'Publiksorl',
        min: 0,
        max: 1,
        step: 0.01,
        format: percent,
      },
    ],
  },
  {
    title: 'Tempo',
    sliders: [
      {
        key: 'speed',
        label: 'Hastighet',
        min: 0.6,
        max: 1.5,
        step: 0.01,
        format: percent,
        hint: 'Ändrar även tonhöjden',
      },
    ],
  },
];

/** Hur mycket av mixen som hörs. Lätt är originalet, Svårt är hela mixen. */
export function MasterSlider({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="macro">
      <span>Lätt</span>
      <input
        type="range"
        aria-label="Svårighet"
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(event) =>
          onChange(Math.min(1, Math.max(0, Math.round(Number(event.target.value) * 100) / 100)))
        }
      />
      <span>Svårt</span>
    </label>
  );
}

export function Presets({
  settings,
  onChange,
}: {
  settings: MixSettings;
  onChange: (settings: MixSettings) => void;
}) {
  const keys = Object.keys(ORIGINAL) as (keyof MixSettings)[];
  const active = PRESETS.find((preset) =>
    keys.every((key) => preset.settings[key] === settings[key]),
  );
  return (
    <div className="chips">
      {PRESETS.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className={preset === active ? 'chip on' : 'chip'}
          aria-pressed={preset === active}
          onClick={() => onChange(preset.settings)}
        >
          {preset.label}
        </button>
      ))}
    </div>
  );
}

export function OriginalCheck({ quiz }: { quiz: Quiz }) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={quiz.original}
        onChange={(event) => quiz.setOriginal(event.target.checked)}
      />
      Lyssna på originalet
    </label>
  );
}

/** Svårighet och originalet. Gäller allt som spelas, oavsett mix. */
export function Listen({ quiz }: { quiz: Quiz }) {
  return (
    <>
      <MasterSlider value={quiz.master} onChange={quiz.setMaster} />
      <OriginalCheck quiz={quiz} />
    </>
  );
}

/**
 * Lägen, publikljud och finjustering för spellistan, eller för den öppna låtens egna mix.
 * children hamnar under lägena och dämpas inte när originalet spelas.
 */
export function SoundControls({
  quiz,
  own,
  fineOnly = false,
  children,
}: {
  quiz: Quiz;
  own: boolean;
  /** Lägena syns redan bredvid. Visar finjusteringen utfälld i stället. */
  fineOnly?: boolean;
  children?: ReactNode;
}) {
  const [fine, setFine] = useState(fineOnly);
  const { session, setMix, activeSet, ambience, activeAmbience, original } = quiz;
  const ownMix = own ? quiz.ownMix : null;
  const settings = own ? quiz.mix : setMix;
  const onChange = own ? quiz.changeMix : quiz.changeSetMix;
  const dim = original ? 'dimmed' : undefined;
  return (
    <div className="sound">
      <p className="hint">
        {ownMix
          ? 'Bara den här låten. De andra låtarna behåller spellistans ljud.'
          : 'Gäller alla låtar som inte har en egen mix.'}
      </p>
      {!fineOnly && (
        <div className={dim} inert={original}>
          <Presets settings={settings} onChange={onChange} />
        </div>
      )}
      {children}
      <div className={dim} inert={original}>
        {ambience.length > 1 && (
          <label className="field">
            Publikljud
            <select
              value={
                ownMix
                  ? (session?.ambience ?? activeSet?.ambience ?? activeAmbience?.name ?? '')
                  : (activeSet?.ambience ?? ambience[0]?.name ?? '')
              }
              onChange={(event) => {
                const name = event.target.value;
                if (ownMix) quiz.update({ ambience: name });
                else quiz.changeSetAmbience(name);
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
        {!fineOnly && (
          <button
            type="button"
            className="disclosure"
            aria-expanded={fine}
            onClick={() => setFine(!fine)}
          >
            {fine ? '▾' : '▸'} Finjustera
          </button>
        )}
        {fine && (
          <MixControls
            settings={settings}
            onChange={onChange}
            crowdUnavailable={quiz.crowdUnavailable}
          />
        )}
      </div>
    </div>
  );
}

interface MixControlsProps {
  settings: MixSettings;
  onChange: (settings: MixSettings) => void;
  /** Sätts när det inte finns något publikljud att spela. */
  crowdUnavailable: string | null;
}

export function MixControls({ settings, onChange, crowdUnavailable }: MixControlsProps) {
  return (
    <div className="groups">
      {GROUPS.map((group) => (
        <fieldset key={group.title} className="group">
          <legend>{group.title}</legend>
          {group.sliders.map((slider) => {
            const unavailable = slider.key === 'crowd' ? crowdUnavailable : null;
            return (
              <label key={slider.key} className="slider">
                <span className="slider-head">
                  <span>{slider.label}</span>
                  <output>{slider.format(settings[slider.key])}</output>
                </span>
                <input
                  type="range"
                  aria-label={slider.label}
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={settings[slider.key]}
                  disabled={unavailable !== null}
                  onChange={(event) =>
                    onChange({ ...settings, [slider.key]: Number(event.target.value) })
                  }
                />
                {(unavailable ?? slider.hint) && (
                  <span className="slider-hint">{unavailable ?? slider.hint}</span>
                )}
              </label>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

/** Mashup och förladdning för hela spellistan. children hamnar under knapparna. */
export function SetTools({ quiz, children }: { quiz: Quiz; children?: ReactNode }) {
  return (
    <div className="tools">
      <button
        type="button"
        className="pill"
        onClick={quiz.toggleMashup}
        disabled={quiz.readyTotal === 0 && !quiz.mashing}
      >
        {quiz.mashing ? 'Stoppa mashup' : 'Mashup'}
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
      {children}
      {quiz.mashupError && <p className="error">{quiz.mashupError}</p>}
      {quiz.preloadError && <p className="error">{quiz.preloadError}</p>}
    </div>
  );
}
