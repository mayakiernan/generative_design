// Read one stool picture to trace it for a replica, live, and save the answer as the Match test fixture:
//   node --import tsx scripts/flatpack/record-match.ts <picture> [out.json]
// The picture stays where it is (it is not copied into the repository); costs a few cents. npm test never calls the API.
import {readFileSync, writeFileSync} from 'node:fs';
import {extname} from 'node:path';
import {stoolsEnv} from './env.js';
import {readMatch} from './match.js';
import {claudeAsk, costOf} from './vision.js';

const [path, out = 'scripts/flatpack/fixtures/recorded-match.json'] = process.argv.slice(2);
if (!path) throw new Error('usage: record-match.ts <picture> [out.json]');
const key = stoolsEnv().ANTHROPIC_API_KEY;
if (!key) throw new Error('no LOCAL_KEY or ANTHROPIC_API_KEY in the shell or .env.local');
const type = {'.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp'}[extname(path).toLowerCase()];
if (!type) throw new Error('the picture must be JPEG, PNG or WebP');
const t0 = Date.now();
const r = await readMatch(claudeAsk(key), {op: 'match', picture: `data:image/${type};base64,${readFileSync(path).toString('base64')}`});
const cost = costOf(r.usage, r.model);
console.log(JSON.stringify(r.read));
console.log(`${r.model}, ${cost.toFixed(3)} USD, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
writeFileSync(out, JSON.stringify({recorded: new Date().toISOString(), model: r.model, usage: r.usage, read: r.read}, null, 1) + '\n');
