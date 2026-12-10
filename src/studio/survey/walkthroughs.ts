/**
 * Walkthrough cards show once per browser. A walkthrough counts as seen as soon as its first card is on screen; the
 * rest of its cards still play out on that visit, but it does not come back after a reload, on another stool, or
 * after Clear. Kept in localStorage; where storage is blocked, only for this page load.
 */
import {useEffect} from 'react';

export type Walkthrough = 'style' | 'seat' | 'legSetup' | 'crossbar' | 'assemble' | 'strength';

const KEY = 'stools-survey.walkthroughs-seen';

const seen = new Set<string>((() => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((w): w is string => typeof w === 'string') : [];
  } catch { return []; }
})());

export const replayWalkthroughs = () => location.protocol === 'file:' || new URLSearchParams(location.search).get('walkthrough') === '1';
export const wasSeen = (w: Walkthrough) => !replayWalkthroughs() && seen.has(w);

export function markSeen(w: Walkthrough) {
  if (replayWalkthroughs() || seen.has(w)) return;
  seen.add(w);
  try { localStorage.setItem(KEY, JSON.stringify([...seen])); } catch { /* storage blocked: remembered until the page closes */ }
}

/** Rendered beside a walkthrough's cards: remembers that walkthrough as seen. */
export function Seen({w}: {w: Walkthrough}) {
  useEffect(() => markSeen(w), [w]);
  return null;
}
