import { STEMS, Stem } from '../audio/settings';
import { StemBuffers } from '../audio/engine';
import { fetchStem } from './api';

const DB_NAME = 'musikquiz-stems';
const STORE = 'stems';

function stemKey(songId: string, stem: Stem): string {
  return `${songId}/${stem}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Kunde inte öppna lagringen.'));
  });
}

let database: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  database ??= openDb().catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Lagringen svarade inte.'));
  });
}

/** Sant om alla fyra spår redan ligger sparade för låten. */
export async function songStored(songId: string): Promise<boolean> {
  const store = (await db()).transaction(STORE).objectStore(STORE);
  const found = await Promise.all(
    STEMS.map((stem) => requestResult(store.getKey(stemKey(songId, stem)))),
  );
  return found.every((key) => key !== undefined);
}

const downloads = new Map<string, Promise<ArrayBuffer>>();

/** Hämtar ett spår, sparar det i webbläsaren och lämnar en egen kopia att avkoda. */
export function loadStem(songId: string, stem: Stem): Promise<ArrayBuffer> {
  const key = stemKey(songId, stem);
  const existing = downloads.get(key);
  const download =
    existing ??
    (async () => {
      try {
        const store = (await db()).transaction(STORE).objectStore(STORE);
        const cached = await requestResult(store.get(key));
        if (cached instanceof Blob) {
          // Webbläsaren kan tappa filen bakom ett sparat spår (NotReadableError). Då hämtas det igen.
          const data = await cached.arrayBuffer().catch(() => null);
          if (data) return data;
        }
        const data = await fetchStem(songId, stem);
        const write = (await db()).transaction(STORE, 'readwrite').objectStore(STORE);
        await requestResult(write.put(new Blob([data], { type: 'audio/wav' }), key));
        return data;
      } finally {
        downloads.delete(key);
      }
    })();
  if (!existing) downloads.set(key, download);
  // Avkodningen tar över bufferten, så varje anrop får en egen kopia.
  return download.then((data) => data.slice(0));
}

/** Hämtar låtens fyra spår och sparar dem. Redan sparade spår läses inte in igen. */
export async function preloadSong(songId: string): Promise<void> {
  if (await songStored(songId)) return;
  await Promise.all(STEMS.map((stem) => loadStem(songId, stem)));
}

export async function decodeStems(ctx: BaseAudioContext, songId: string): Promise<StemBuffers> {
  const [vocals, drums, bass, other] = await Promise.all(
    STEMS.map(async (stem) => ctx.decodeAudioData(await loadStem(songId, stem))),
  );
  return { vocals, drums, bass, other };
}
