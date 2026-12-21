import { MixSettings, Region, Stem } from '../audio/settings';

export type SongStatus =
  | 'queued'
  | 'downloading'
  | 'separating'
  | 'ready'
  | 'error';

export interface Song {
  id: string;
  title: string;
  status: SongStatus;
  /** Andel av uppdelningen som är klar, 0–1. */
  progress: number;
  error: string | null;
  duration: number | null;
}

export interface Ambience {
  name: string;
  url: string;
}

/** En låt i en spellista. Inställningar som är null ärvs från spellistan. */
export interface SongSetup {
  songId: string;
  settings: Partial<MixSettings> | null;
  region: Region | null;
  clipName: string | null;
  ambience: string | null;
}

/** En spellista. Ljudet gäller alla låtar som inte har en egen mix. */
export interface QuizSet {
  id: string;
  name: string;
  created: number;
  settings: Partial<MixSettings> | null;
  ambience: string | null;
  songs: SongSetup[];
}

async function check(response: Response): Promise<Response> {
  if (response.ok) return response;
  let message = `Servern svarade ${response.status}.`;
  try {
    const body = await response.json();
    if (typeof body.detail === 'string') message = body.detail;
  } catch {
    // Svaret var inte JSON. Statuskoden får räcka.
  }
  throw new Error(message);
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  return (await check(await fetch(url, init))).json();
}

export function listSongs(): Promise<Song[]> {
  return getJson('/api/songs');
}

export function addFromLink(url: string, setId: string): Promise<Song> {
  return getJson('/api/songs/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, setId }),
  });
}

export interface SpotifyStatus {
  configured: boolean;
  connected: boolean;
  redirectUri: string;
}

export interface SpotifyImportResult {
  setId: string;
  name: string;
  added: number;
  songs: Song[];
}

export function spotifyStatus(): Promise<SpotifyStatus> {
  return getJson('/api/spotify/status');
}

export function importSpotifyPlaylist(url: string): Promise<SpotifyImportResult> {
  return getJson('/api/songs/spotify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

export function isSpotifyPlaylist(url: string): boolean {
  return /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?playlist\/|spotify:playlist:/i.test(url.trim());
}

export function addFromFile(file: File, setId: string): Promise<Song> {
  const body = new FormData();
  body.append('file', file);
  body.append('setId', setId);
  return getJson('/api/songs/upload', { method: 'POST', body });
}

export async function deleteSong(id: string): Promise<void> {
  await check(await fetch(`/api/songs/${id}`, { method: 'DELETE' }));
}

export async function fetchStem(id: string, stem: Stem): Promise<ArrayBuffer> {
  return (await check(await fetch(`/api/songs/${id}/stems/${stem}`))).arrayBuffer();
}

export function listSets(): Promise<QuizSet[]> {
  return getJson('/api/sets');
}

export function createSet(name: string): Promise<QuizSet> {
  return getJson('/api/sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export function renameSet(id: string, name: string): Promise<QuizSet> {
  return getJson(`/api/sets/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export async function deleteSet(id: string): Promise<void> {
  await check(await fetch(`/api/sets/${id}`, { method: 'DELETE' }));
}

export function addSongToSet(setId: string, songId: string): Promise<QuizSet> {
  return getJson(`/api/sets/${setId}/songs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ songId }),
  });
}

export async function removeSongFromSet(setId: string, songId: string): Promise<void> {
  await check(await fetch(`/api/sets/${setId}/songs/${songId}`, { method: 'DELETE' }));
}

export function reorderSet(setId: string, songIds: string[]): Promise<QuizSet> {
  return getJson(`/api/sets/${setId}/order`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ songIds }),
  });
}

export function saveSetSound(
  setId: string,
  sound: { settings: Partial<MixSettings> | null; ambience: string | null },
): Promise<QuizSet> {
  return getJson(`/api/sets/${setId}/sound`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sound),
  });
}

export function saveSongSetup(setId: string, songId: string, setup: SongSetup): Promise<SongSetup> {
  return getJson(`/api/sets/${setId}/songs/${songId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(setup),
  });
}

export function listAmbience(): Promise<Ambience[]> {
  return getJson('/api/ambience');
}

export async function fetchAudio(url: string): Promise<ArrayBuffer> {
  return (await check(await fetch(url))).arrayBuffer();
}

/** Skickar ett WAV-klipp till servern och får tillbaka det som mp3. */
export async function convertToMp3(wav: Blob): Promise<Blob> {
  const body = new FormData();
  body.append('file', wav, 'clip.wav');
  return (await check(await fetch('/api/mp3', { method: 'POST', body }))).blob();
}
