import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const {build} = createRequire(import.meta.resolve('vite'))('esbuild');
const output = process.argv[2] ? resolve(process.argv[2]) : resolve(repo, 'dist/stools-survey-preview.html');
const wasmPlugin = {name: 'embedded-wasm', setup(builder) {
  builder.onResolve({filter: /^manifold-3d\/manifold\.wasm\?url$/}, () => ({
    path: require.resolve('manifold-3d/manifold.wasm'),
  }));
}};
const options = {
  absWorkingDir: repo, bundle: true, minify: true, write: false, format: 'esm', platform: 'browser',
  external: ['node:module'], loader: {'.wasm': 'dataurl', '.jpg': 'dataurl'},
};
const worker = await build({...options, entryPoints: ['src/studio/survey/strengthWorker.ts'], plugins: [wasmPlugin]});
const workerText = worker.outputFiles[0].text;
const photoWorker = await build({...options, entryPoints: ['src/studio/stools/photoWorker.ts']});
const photoWorkerText = photoWorker.outputFiles[0].text;
// The replacement callbacks keep dollar sequences in the bundled worker source literal.
const workerPlugin = {name: 'embedded-worker', setup(builder) {
  builder.onLoad({filter: /[/]SheetPhotos\.tsx$/}, ({path}) => ({
    contents: readFileSync(path, 'utf8').replace(
      "new URL('../photoWorker.ts', import.meta.url)",
      () => `URL.createObjectURL(new Blob([${JSON.stringify(photoWorkerText)}], {type: 'text/javascript'}))`,
    ),
    loader: 'tsx',
  }));
  builder.onLoad({filter: /[/]fortify\.ts$/}, ({path}) => ({
    contents: readFileSync(path, 'utf8').replace(
      "new URL('./strengthWorker.ts', import.meta.url)",
      () => `URL.createObjectURL(new Blob([${JSON.stringify(workerText)}], {type: 'text/javascript'}))`,
    ),
    loader: 'ts',
  }));
}};
const result = await build({...options, entryPoints: ['src/studioSurvey.tsx'],
  outfile: 'sample-stool.js', plugins: [wasmPlugin, workerPlugin],
});
const js = result.outputFiles.find(file => file.path.endsWith('.js')).text.replace(/<\/script/gi, '<\\/script');
const css = result.outputFiles.find(file => file.path.endsWith('.css')).text;
mkdirSync(dirname(output), {recursive: true});
writeFileSync(output, `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stools Survey</title>
<style>${css}</style><div id="sample-status" role="status"></div><div id="root"></div><script type="module">${js}</script></html>`);
