// Vercel Function for Slot Studio: POST /api/stools, the Stools page's Claude calls, agent turns and the optional
// vision proxy. bundle-api.mjs bundles this, with the SDK and zod inlined, into deploy/slot-studio/api/stools.mjs.
// The site's middleware already asks for the password; the handler checks it again (unless SITE_OPEN=1).
import {handleStools} from './api.js';

export async function POST(request: Request): Promise<Response> {
  return handleStools(request, {
    apiKey: process.env.ANTHROPIC_API_KEY, password: process.env.SITE_PASSWORD, open: process.env.SITE_OPEN === '1', deployed: true,
    runpod: {apiKey: process.env.RUNPOD_API_KEY, endpoint: process.env.STOOLS_VISION_ENDPOINT},
    log: line => console.log(line),
  });
}
