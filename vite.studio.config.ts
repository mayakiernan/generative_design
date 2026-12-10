import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {slotwrightPlugin} from './scripts/slotwright/dev-plugin';
import {stoolsPlugin} from './scripts/flatpack/dev-plugin';
// Slot Studio on its own: the studio pages built into deploy/slot-studio/public, which `npm run studio:deploy`
// sends to its own Vercel project (deploy/slot-studio/vercel.json serves the page at the site's root).
// In dev, slotwrightPlugin serves POST /api/slotwright for the Atlas page's agent mode and stoolsPlugin serves POST
// /api/stools for the Stools page (deployed, each is a function). Workers are ES modules (every page creates them
// with type: 'module'), so a worker that loads code on demand, like the Stools worker, can be split into chunks.
// Run folders are written while a page is open (a command-line stool run writes assembly.html); watching them would
// reload the page and end any design run on it. onnxruntime-web (the Stools edge model) is left out of dep
// pre-bundling: it loads its own wasm and glue, by the URLs samWeb.ts gives it.
export default defineConfig({plugins: [react(), slotwrightPlugin(), stoolsPlugin()], base: './', worker: {format: 'es'}, optimizeDeps: {exclude: ['onnxruntime-web']}, server: {watch: {ignored: ['**/flatpack-runs/**', '**/slotwright-runs/**', '**/atlas-runs/**']}}, build: {outDir: 'deploy/slot-studio/public', emptyOutDir: true, rollupOptions: {input: {studio: 'studio/index.html', pieces: 'studio/possible-pieces/index.html', forms: 'studio/forms/index.html', atlas: 'studio/atlas/index.html', blog: 'studio/blog/index.html', bottles: 'studio/bottles/index.html', stools: 'studio/stools/index.html', stools2: 'studio/stools2/index.html', survey: 'studio/survey/index.html', surveyReview: 'studio/survey/review/index.html'}}}});
