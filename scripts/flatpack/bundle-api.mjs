// Bundles Slot Studio's /api/stools function into one file the slot-studio Vercel project can run as is.
// manifold-3d is left out: the geometry kernel is only ever loaded in the browser and by the command line.
import {build} from 'esbuild';
import {copyFile} from 'node:fs/promises';

await build({
  entryPoints: ['scripts/flatpack/api-entry.ts'],
  outfile: 'deploy/slot-studio/api/stools.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  external: ['manifold-3d', 'sharp', 'vite'],
  // Some dependencies still call require(); give the ES module one.
  banner: {js: "import {createRequire as __createRequire} from 'node:module'; const require = __createRequire(import.meta.url);"},
  logLevel: 'info',
});

await copyFile('api/stools-survey-submission.mjs', 'deploy/slot-studio/api/stools-survey-submission.mjs');
