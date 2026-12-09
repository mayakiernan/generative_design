import {createHash, timingSafeEqual} from 'node:crypto';

const MAX_BYTES = 2_000_000;

const ENTRIES = 'stools-survey:entries:v1';
// Survey questions answered on the 1 to 7 scale. Entries from before the ninth question have eight.
const QUESTION_COUNTS = [8, 9];
const COMMENTS_MAX = 2000;
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const noCache = {'Cache-Control': 'no-store'};

async function storage(command) {
  // Upstash names, or the names the Vercel Marketplace install of Upstash for Redis sets.
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('Storage is unavailable');
  const response = await fetch(url, {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error('Storage request failed');
  const result = await response.json();
  if (result.error || !Object.hasOwn(result, 'result')) throw new Error('Storage command failed');
  return result.result;
}

export async function POST(request) {
  if (Number(request.headers.get('content-length')) > MAX_BYTES) {
    return Response.json({error: 'Submission is too large.'}, {status: 413});
  }
  let submission;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > MAX_BYTES) {
      return Response.json({error: 'Submission is too large.'}, {status: 413});
    }
    submission = JSON.parse(body);
  } catch {
    return Response.json({error: 'Invalid submission.'}, {status: 400});
  }
  if (typeof submission?.id !== 'string' || !VALID_ID.test(submission.id)
    || typeof submission.participantName !== 'string' || submission.participantName.length > 150
    || !Array.isArray(submission.answers) || !QUESTION_COUNTS.includes(submission.answers.length)
    || !submission.answers.every(value => Number.isInteger(value) && value >= 1 && value <= 7)
    || (submission.comments !== undefined && (typeof submission.comments !== 'string' || submission.comments.length > COMMENTS_MAX))
    || !Number.isSafeInteger(submission.elapsedSeconds) || submission.elapsedSeconds < 0
    || typeof submission.design?.name !== 'string' || !submission.design?.inputs
    || !Array.isArray(submission.cut?.sheets) || typeof submission.cncInstructions !== 'string') {
    return Response.json({error: 'Invalid design or cut files.'}, {status: 400});
  }
  try {
    const record = JSON.stringify({...submission, submittedAt: new Date().toISOString()});
    const written = await storage(['HSETNX', ENTRIES, submission.id, record]);
    if (written !== 0 && written !== 1) throw new Error('Storage write failed');
    return Response.json({id: submission.id}, {status: 201});
  } catch {
    return Response.json({error: 'Submission storage is unavailable.'}, {status: 503});
  }
}

function canReview(request) {
  const password = process.env.STOOLS_SURVEY_REVIEW_PASSWORD;
  const authorization = request.headers.get('authorization') ?? '';
  if (!password || !authorization.startsWith('Basic ')) return false;
  const credentials = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
  const colon = credentials.indexOf(':');
  if (colon < 0 || credentials.slice(0, colon) !== 'reviewer') return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(password), digest(credentials.slice(colon + 1)));
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[character]);

export async function GET(request) {
  if (!canReview(request)) {
    return new Response('Sign in to review contest entries.', {status: 401, headers: {
      ...noCache, 'WWW-Authenticate': 'Basic realm="Stools Survey", charset="UTF-8"',
    }});
  }
  const params = new URL(request.url).searchParams;
  const id = params.get('id');
  const format = params.get('format');
  try {
    if (id) {
      if (!VALID_ID.test(id)) return new Response('Invalid entry ID.', {status: 400, headers: noCache});
      const record = await storage(['HGET', ENTRIES, id]);
      if (!record) return new Response('Entry not found.', {status: 404, headers: noCache});
      const entry = JSON.parse(record);
      if (format === 'cut') {
        const fileName = params.get('file');
        const match = /^sheet-(\d+)-(inside\.svg|outside\.svg|layout\.dxf)$/.exec(fileName ?? '');
        const sheet = match && entry.cut.sheets[Number(match[1]) - 1];
        const file = fileName === 'cnc-instructions.txt' ? entry.cncInstructions
          : sheet && ({'inside.svg': sheet.inside, 'outside.svg': sheet.outside, 'layout.dxf': sheet.dxf})[match[2]];
        if (typeof file !== 'string') return new Response('File not found.', {status: 404, headers: noCache});
        return new Response(file, {headers: {...noCache, 'Content-Type': 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${fileName}"`}});
      }
      return new Response(record, {headers: {...noCache, 'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="stool-${id}.json"`}});
    }

    const result = await storage(['HGETALL', ENTRIES]);
    const values = Array.isArray(result) ? result.filter((_, i) => i % 2 === 1) : Object.values(result ?? {});
    const entries = values.map(value => JSON.parse(value)).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    if (format === 'csv') {
      const header = ['Entry ID', 'Submitted at (UTC)', 'Participant name', 'Stool name', 'Style', 'Seconds from entry',
        'Q1 Creative control', 'Q2 Intentionality', 'Q3 Effort', 'Q4 Personal identity', 'Q5 Independence',
        'Q6 Ease of trying designs', 'Q7 Exploration without repetition', 'Q8 Likelihood of making more',
        'Q9 Wish the agent helped more with buildability', 'Other thoughts'];
      const rows = entries.map(entry => [entry.id, entry.submittedAt, entry.participantName, entry.design.name,
        entry.design.inputs.structure, entry.elapsedSeconds,
        ...Array.from({length: Math.max(...QUESTION_COUNTS)}, (_, i) => entry.answers[i] ?? ''), entry.comments ?? '']);
      return new Response('\ufeff' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'), {
        headers: {...noCache, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stools-survey-responses.csv"'},
      });
    }
    const rows = entries.map(entry => {
      const link = `?id=${encodeURIComponent(entry.id)}`;
      const files = entry.cut.sheets.flatMap((sheet, index) =>
        [['inside.svg', sheet.inside], ['outside.svg', sheet.outside], ['layout.dxf', sheet.dxf]]
          .filter(([, content]) => typeof content === 'string')
          .map(([file]) => `<a href="${link}&amp;format=cut&amp;file=sheet-${index + 1}-${file}">Sheet ${index + 1} ${file}</a>`));
      return `<tr><td>${escapeHtml(entry.design.name)}</td><td>${escapeHtml(entry.participantName)}</td>
        <td>${escapeHtml(entry.design.inputs.structure)}</td><td>${escapeHtml(entry.submittedAt)}</td>
        <td>${escapeHtml(entry.comments ?? '')}</td>
        <td><a href="${link}">Design JSON</a> · <a href="${link}&amp;format=cut&amp;file=cnc-instructions.txt">CNC instructions</a>
        ${files.length ? ' · ' + files.join(' · ') : ''}</td></tr>`;
    }).join('');
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Stools Survey Entries</title>
      <h1>Stools Survey Entries</h1><p><a href="?format=csv">Export responses for Excel</a></p>
      <table><thead><tr><th>Stool</th><th>Participant</th><th>Style</th><th>Submitted (UTC)</th><th>Other thoughts</th><th>Files</th></tr></thead>
      <tbody>${rows}</tbody></table></html>`, {headers: {...noCache, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"}});
  } catch {
    return new Response('Submission storage is unavailable.', {status: 503, headers: noCache});
  }
}
