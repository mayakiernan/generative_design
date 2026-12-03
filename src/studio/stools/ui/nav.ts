/**
 * Where you are on the Stools page, in the address's hash: #/ is the home page, #/d/<id>/<step> a stool at one of its
 * steps, and #/d/<id>/generate/<result> one of its finished designs. The hash needs no server routes, and the
 * browser's back button walks the steps.
 */
import {useSyncExternalStore} from 'react';
import {StoolsClient} from '../client';
import {STEPS, type Step} from '../designs';

export type Route = {page: 'home'} | {page: 'design'; id: string; step: Step | null; result: string | null};

export function parseRoute(hash: string): Route {
  const m = /^#\/d\/([^/]+)(?:\/([a-z]+))?(?:\/(.+))?$/.exec(hash);
  if (!m) return {page: 'home'};
  const step = STEPS.some(s => s.id === m[2]) ? (m[2] as Step) : null;
  return {page: 'design', id: decodeURIComponent(m[1]), step, result: step === 'generate' && m[3] ? decodeURIComponent(m[3]) : null};
}

const subscribe = (l: () => void) => { window.addEventListener('hashchange', l); return () => window.removeEventListener('hashchange', l); };
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return parseRoute(hash);
}

export const stepHash = (id: string, step: Step, result?: string | null) => `#/d/${encodeURIComponent(id)}/${step}${result ? `/${encodeURIComponent(result)}` : ''}`;
export function go(hash: string) { if (location.hash !== hash) location.hash = hash; window.scrollTo(0, 0); }

/** The page's judge: it builds reference stools and replays agents' designs, and never runs design code. */
export const judge = new StoolsClient();
