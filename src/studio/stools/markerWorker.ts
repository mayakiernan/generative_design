/** Finds the scale marker in a photo off the page's thread (a big photo takes a moment on a phone). */
import {detectMarker, type Gray} from './marker';

self.onmessage = (e: MessageEvent<Gray>) => {
  let corners = null;
  try { corners = detectMarker(e.data); } catch { /* not found */ }
  (self as unknown as Worker).postMessage(corners);
};
