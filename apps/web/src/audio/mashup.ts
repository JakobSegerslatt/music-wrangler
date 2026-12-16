import {
  Graph,
  Sources,
  StemBuffers,
  applySettings,
  buildGraph,
  measureMusicGain,
  startSources,
} from './engine';
import { MixSettings, Region, blendSettings } from './settings';

/** Så länge en låt hörs i mashupen, mätt i uppspelningstid. */
export const MASHUP_MIN_SECONDS = 20;
export const MASHUP_MAX_SECONDS = 30;
/** Hur länge två låtar hörs samtidigt i övergången. */
const CROSSFADE_SECONDS = 3;

export interface MashupTrack {
  songId: string;
  settings: MixSettings;
  /** Start och slut i låtens egen tid. */
  region: Region;
  ambienceUrl: string | null;
}

/**
 * Väljer hur långt utdrag som spelas. Sparad längd behålls när den ligger
 * mellan 20 och 30 sekunder, och klipps av mot det intervallet annars.
 */
export function mashupSpan(saved: Region | null, duration: number, speed: number): Region | null {
  if (!(duration > 1) || !(speed > 0)) return null;
  const start = Math.min(Math.max(saved?.start ?? 0, 0), Math.max(0, duration - 1));
  const available = (duration - start) / speed;
  if (available < 1) return null;
  const savedListen = saved ? Math.max(0, saved.end - saved.start) / speed : 25;
  const listen = Math.min(
    MASHUP_MAX_SECONDS,
    available,
    Math.max(savedListen, Math.min(MASHUP_MIN_SECONDS, available)),
  );
  return { start, end: start + listen * speed };
}

interface Clip {
  buffers: StemBuffers;
  crowd: AudioBuffer | null;
  settings: MixSettings;
  region: Region;
  musicGain: number;
}

export interface MashupHooks {
  onSong: (songId: string | null) => void;
  loadStems: (songId: string) => Promise<StemBuffers>;
  loadCrowd: (url: string) => Promise<AudioBuffer>;
}

/** Två kedjor som turas om, så att en låt kan tona ut medan nästa tonar in. */
export class Mashup {
  readonly ctx = new AudioContext();
  private readonly decks = [new Deck(this.ctx), new Deck(this.ctx)];
  private generation = 0;
  private master = 1;
  private readonly crowds = new Map<string, Promise<AudioBuffer>>();

  stop(): void {
    this.generation++;
    for (const deck of this.decks) deck.stop();
  }

  /**
   * 0 spelar originalet, 1 den sparade mixen. Klipp som redan hörs uppdateras
   * direkt. Övergången till nästa låt behåller hastigheten från starten.
   */
  setMaster(amount: number): void {
    if (amount === this.master) return;
    this.master = amount;
    for (const deck of this.decks) deck.retarget(amount);
  }

  async start(tracks: MashupTrack[], hooks: MashupHooks): Promise<void> {
    const run = ++this.generation;
    await this.ctx.resume();
    if (run !== this.generation) return;
    for (const deck of this.decks) deck.stop();

    let upcoming: Promise<Clip | null> | null = null;
    let when = this.ctx.currentTime + 0.08;
    let started = false;
    for (let index = 0; index < tracks.length; index++) {
      if (run !== this.generation) return;
      const track = tracks[index];
      const loading = upcoming ?? this.loadClip(track, hooks);
      upcoming = index + 1 < tracks.length ? this.loadClip(tracks[index + 1], hooks) : null;
      const clip = await loading;
      if (run !== this.generation) return;
      if (!clip) continue;

      const heard = blendSettings(clip.settings, this.master);
      const outputSeconds = (clip.region.end - clip.region.start) / heard.speed;
      const cross = Math.min(CROSSFADE_SECONDS, outputSeconds / 3);
      const fadeIn = started ? cross : Math.min(1, outputSeconds / 3);
      started = true;
      when = Math.max(when, this.ctx.currentTime + 0.05);
      hooks.onSong(track.songId);
      this.decks[index % 2].play(clip, heard, when, fadeIn, cross);

      const handoff = when + outputSeconds - (index + 1 < tracks.length ? cross : 0);
      const finished = await waitUntil(this.ctx, handoff, () => run !== this.generation);
      if (!finished) return;
      when = handoff;
    }
    if (run !== this.generation) return;
    if (!started) throw new Error('Ingen låt gick att spela.');
    hooks.onSong(null);
  }

  private loadClip(track: MashupTrack, hooks: MashupHooks): Promise<Clip | null> {
    const crowd = track.ambienceUrl
      ? this.crowdBuffer(track.ambienceUrl, hooks.loadCrowd).catch(() => null)
      : Promise.resolve(null);
    return Promise.all([hooks.loadStems(track.songId), crowd])
      .then(([buffers, crowdBuffer]) => ({
        buffers,
        crowd: crowdBuffer,
        settings: track.settings,
        region: track.region,
        musicGain: measureMusicGain(buffers),
      }))
      .catch(() => null);
  }

  private crowdBuffer(url: string, load: (url: string) => Promise<AudioBuffer>): Promise<AudioBuffer> {
    const cached = this.crowds.get(url);
    if (cached) return cached;
    const pending = load(url);
    this.crowds.set(url, pending);
    pending.catch(() => this.crowds.delete(url));
    return pending;
  }
}

class Deck {
  readonly graph: Graph;
  private readonly level: GainNode;
  private sources: Sources | null = null;
  /** Sparad mix, innan masterstyrkan skalat den. */
  private base: MixSettings | null = null;
  private heardSpeed = 1;

  constructor(ctx: AudioContext) {
    this.graph = buildGraph(ctx);
    this.level = ctx.createGain();
    this.graph.output.connect(this.level).connect(ctx.destination);
  }

  play(clip: Clip, heard: MixSettings, when: number, fadeIn: number, fadeOut: number): void {
    this.stop();
    this.base = clip.settings;
    this.heardSpeed = heard.speed;
    this.graph.musicGain.gain.value = clip.musicGain;
    applySettings(this.graph, heard, false);
    const outputSeconds = (clip.region.end - clip.region.start) / heard.speed;
    const gain = this.level.gain;
    gain.cancelScheduledValues(when);
    gain.setValueAtTime(0, when);
    gain.linearRampToValueAtTime(1, when + fadeIn);
    const fadeOutAt = when + Math.max(fadeIn, outputSeconds - fadeOut);
    gain.setValueAtTime(1, fadeOutAt);
    gain.linearRampToValueAtTime(0, when + outputSeconds);
    this.sources = startSources(
      this.graph,
      clip.buffers,
      clip.crowd,
      heard,
      clip.region,
      when,
      false,
    );
    try {
      this.sources.crowd?.stop(when + outputSeconds);
    } catch {
      // Källan hann redan ta slut.
    }
  }

  /** Lägger på en ny masterstyrka utan att starta om klippet. */
  retarget(amount: number): void {
    if (!this.base || !this.sources) return;
    const heard = blendSettings(this.base, amount);
    if (heard.speed !== this.heardSpeed) {
      const now = this.graph.ctx.currentTime;
      for (const source of this.sources.stems) {
        source.playbackRate.setValueAtTime(heard.speed, now);
      }
      this.heardSpeed = heard.speed;
    }
    applySettings(this.graph, heard, true);
  }

  stop(): void {
    const now = this.graph.ctx.currentTime;
    this.level.gain.cancelScheduledValues(now);
    this.level.gain.setValueAtTime(0, now);
    this.base = null;
    if (!this.sources) return;
    for (const source of [...this.sources.stems, this.sources.crowd]) {
      if (!source) continue;
      try {
        source.stop();
      } catch {
        // Källan var redan stoppad.
      }
      source.disconnect();
    }
    this.sources = null;
  }
}

/** Väntar tills ljudklockan når `time`. Avbryts direkt när mashupen stoppas. */
function waitUntil(ctx: AudioContext, time: number, cancelled: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const tick = () => {
      if (cancelled()) {
        resolve(false);
        return;
      }
      const remaining = time - ctx.currentTime;
      if (remaining <= 0) {
        resolve(true);
        return;
      }
      setTimeout(tick, Math.min(200, remaining * 1000));
    };
    tick();
  });
}
