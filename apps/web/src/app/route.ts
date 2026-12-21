import { useMemo, useSyncExternalStore } from 'react';

/** Var man är i appen. Allt ligger i adressen, så att bakåt, framåt och omladdning fungerar. */
export interface Route {
  view: 'admin' | 'show';
  list: string | null;
  /** Admin: låten som är öppen. Show: låten på scenen. */
  song: string | null;
  drawer: boolean;
}

export const NARROW = '(max-width: 800px)';
const defaultView = window.matchMedia(NARROW).matches ? 'show' : 'admin';
const SPOTIFY_RETURN_KEY = 'musikquiz:spotify-return';
const CHANGE = 'routechange';
// Vyerna byts ut i stället för att laddas, så webbläsaren vet inte var man var. Admin sköter det själv.
window.history.scrollRestoration = 'manual';

function parseRoute(search: string): Route {
  const params = new URLSearchParams(search);
  const view = params.get('view');
  return {
    view: view === 'admin' || view === 'show' ? view : defaultView,
    list: params.get('list'),
    song: params.get('song'),
    drawer: params.has('drawer'),
  };
}

function routeSearch(route: Route): string {
  const params = new URLSearchParams({ view: route.view });
  if (route.list) params.set('list', route.list);
  if (route.song) params.set('song', route.song);
  if (route.drawer) params.set('drawer', '1');
  return `?${params}`;
}

export function navigate(changes: Partial<Route>, mode: 'push' | 'replace') {
  const search = routeSearch({ ...parseRoute(window.location.search), ...changes });
  if (search === window.location.search) return;
  if (mode === 'push') window.history.pushState({ previous: window.location.search }, '', search);
  else window.history.replaceState(window.history.state, '', search);
  window.dispatchEvent(new Event(CHANGE));
}

/**
 * Går tillbaka om förra steget i historiken är dit changes leder, så att man hamnar exakt där man
 * var. Låten jämförs bara om den ingår i changes, eftersom Show byter låt utan nya steg.
 */
export function goBack(changes: Partial<Route>, fallback: 'push' | 'replace') {
  const previous: unknown = window.history.state?.previous;
  if (typeof previous === 'string') {
    const target = { ...parseRoute(window.location.search), ...changes };
    const before = parseRoute(previous);
    const keys: (keyof Route)[] = ['view', 'list', 'drawer', ...(Object.keys(changes) as (keyof Route)[])];
    if (keys.every((key) => before[key] === target[key])) {
      window.history.back();
      return;
    }
  }
  navigate(changes, fallback);
}

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

export function useRoute(): Route {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return useMemo(() => parseRoute(search), [search]);
}

/** Spotify skickar alltid tillbaka till startsidan. Kom ihåg var man klickade. */
export function rememberSpotifyReturn() {
  sessionStorage.setItem(SPOTIFY_RETURN_KEY, window.location.search);
}

// Körs innan appen läser adressen. Svaret från Spotify följer med så att Admin kan visa det.
const returned = new URLSearchParams(window.location.search);
if (returned.has('spotify')) {
  const saved = sessionStorage.getItem(SPOTIFY_RETURN_KEY);
  sessionStorage.removeItem(SPOTIFY_RETURN_KEY);
  const params = new URLSearchParams(routeSearch({ ...parseRoute(saved ?? ''), view: 'admin' }));
  for (const key of ['spotify', 'message']) {
    const value = returned.get(key);
    if (value !== null) params.set(key, value);
  }
  window.history.replaceState(window.history.state, '', `?${params}`);
}
