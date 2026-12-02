// Vite dev server only: serves POST /api/stools with the handler the Slot Studio function uses, so the Stools page's
// Claude calls run locally. The API key comes from the shell or .env.local and stays in Node. Responses are piped
// through as they arrive (the agent turn streams).
import type {Plugin} from 'vite';
import {stoolsEnv} from './env.js';
import {handleStools, type StoolsEnv} from './api.js';

type Server = Parameters<NonNullable<Extract<Plugin['configureServer'], Function>>>[0];

export function stoolsPlugin(extra: Pick<StoolsEnv, 'ops'> = {}): Plugin {
  return {name: 'stools-api', configureServer: s => mount(s, extra), configurePreviewServer: s => mount(s as unknown as Server, extra)};
}

function mount(server: Server, extra: Pick<StoolsEnv, 'ops'>) {
  server.middlewares.use('/api/stools', async (req, res) => {
    const env = stoolsEnv(server.config.mode, server.config.root);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    // When the page drops the request (Stop, or a reload), stop the Claude call too.
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) gone.abort(); });
    const request = new Request(`http://${req.headers.host}/api/stools`, {method: req.method, headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined, signal: gone.signal});
    const response = await handleStools(request, {apiKey: env.ANTHROPIC_API_KEY, password: env.SITE_PASSWORD || undefined, deployed: false, turnSeconds: 1800, runpod: {apiKey: env.RUNPOD_API_KEY, endpoint: env.STOOLS_VISION_ENDPOINT}, log: line => server.config.logger.info(`[stools] ${line}`), ...extra});
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    if (!response.body) { res.end(); return; }
    const reader = response.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) res.write(r.value);
    res.end();
  });
}
