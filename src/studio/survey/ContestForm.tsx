import {useEffect, useRef, useState, type FormEvent} from 'react';
import {build, defaultLayout} from '../../stools2/engine';
import {cncInstructions, cutFiles, type Cut} from '../../stools2/fab';
import type {Design2} from './store';

const QUESTIONS = [
  <>I had control over the <strong>creative decisions</strong> that shaped the final product.</>,
  <>I was <strong>intentional</strong> about the creative decisions I made.</>,
  <>I put physical or mental <strong>effort</strong> into this work.</>,
  'The finished product reflects my values, personality, and identity.',
  'I worked independently during the creative process.',
  <>The tool made it easy to try <strong>several different</strong> stool designs.</>,
  <>I could explore <strong>multiple designs</strong> without a lot of repetitive work.</>,
  'If manufacturing original pieces were easier, I would do it more often.',
  <>I wish the agent had been more helpful in making my stool <strong>buildable</strong>.</>,
];
/** The open question at the end; answers longer than this are refused by the server. */
const COMMENTS_MAX = 2000;

const entryTime = (() => {
  const now = Date.now();
  try {
    const key = 'stools-survey.entry-time';
    const stored = Number(sessionStorage.getItem(key));
    if (stored > 0 && stored <= now) return stored;
    sessionStorage.setItem(key, String(now));
  } catch { /* Storage can be disabled in the browser. */ }
  return now;
})();

export function ContestForm({d, preparedCut}: {d: Design2; preparedCut?: Cut}) {
  const [status, setStatus] = useState<'ready' | 'saving' | 'saved' | 'preview' | 'error'>('ready');
  useEffect(() => { window.scrollTo(0, 0); }, []);
  const pending = useRef(false);
  const submissionId = useRef<string | null>(null);
  const elapsedSeconds = useRef<number | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setStatus('saving');
    const fields = new FormData(event.currentTarget);
    try {
      const name = d.name.trim() || 'Untitled stool';
      const layout = d.layout ?? defaultLayout(d.inputs);
      const model = build(d.inputs, layout);
      const cut = preparedCut ?? cutFiles(model, d.inputs, name);
      const key = `stools-survey.submission-id.${d.id}`;
      if (!submissionId.current) {
        submissionId.current = crypto.randomUUID();
        try {
          submissionId.current = sessionStorage.getItem(key) ?? submissionId.current;
          sessionStorage.setItem(key, submissionId.current);
        } catch { /* Retain the ID in memory for a retry. */ }
      }
      elapsedSeconds.current ??= Math.floor(Math.max(0, Date.now() - entryTime) / 1000);
      const payload = JSON.stringify({
        id: submissionId.current,
        participantName: String(fields.get('participantName') ?? '').trim(),
        answers: QUESTIONS.map((_, index) => Number(fields.get(`q${index + 1}`))),
        comments: String(fields.get('comments') ?? '').trim().slice(0, COMMENTS_MAX),
        elapsedSeconds: elapsedSeconds.current,
        design: {...d, name, layout, chat: []},
        issues: model.issues, cut, cncInstructions: cncInstructions(cut, d.inputs, name, 'stool'),
      });
      if (location.protocol === 'file:') {
        localStorage.setItem(`stools-survey.preview-submission.${submissionId.current}`, payload);
        setStatus('preview');
      } else {
        const response = await fetch('/api/stools-survey-submission', {
          method: 'POST', headers: {'Content-Type': 'application/json'}, body: payload,
        });
        if (!response.ok) throw new Error('Submission failed');
        setStatus('saved');
      }
    } catch {
      setStatus('error');
    } finally {
      pending.current = false;
    }
  }

  return <main className="d2-contest">
    <header className="d2-head">
      <div>
        <h1>CONTEST ?’s</h1>
        <p>Please answer honestly! There are no right answers to these questions.</p>
      </div>
      <a href="#/" className="d2-next-button"><span aria-hidden="true">↖</span> To All Stools</a>
    </header>
    {status === 'saved' || status === 'preview' ? <section className="d2-contest-form" role="status">
      <h2>Thanks for participating!</h2>
      <p>{status === 'saved' ? 'Your design and responses were submitted.' : 'Your preview entry was saved in this browser.'}</p>
    </section> : <form className="d2-contest-form" onSubmit={submit}>
      <ol>{QUESTIONS.map((question, index) => (
        <li key={index}><fieldset>
          <legend>{question}</legend>
          <div className="d2-contest-scale">
            <span>Strongly Disagree</span>
            <div>{Array.from({length: 7}, (_, i) => (
              <label key={i}><input type="radio" name={`q${index + 1}`} value={i + 1} required aria-label={`${i + 1} of 7`} /><span aria-hidden="true">{i + 1}</span></label>
            ))}</div>
            <span>Strongly Agree</span>
          </div>
        </fieldset></li>
      ))}
        <li><label className="d2-contest-comment">Any other thoughts you'd like to share? <small>(optional)</small>
          <textarea name="comments" rows={5} maxLength={COMMENTS_MAX} />
        </label></li>
      </ol>
      <label className="d2-contest-name">Your name <small>(optional, only for contest winning)</small>
        <input name="participantName" autoComplete="name" maxLength={150} />
      </label>
      <div className="d2-contest-actions">
        <button className="d2-btn d2-btn-go d2-next-button" type="submit" disabled={status === 'saving'}>
          {status === 'saving' ? 'Submitting…' : <>Submit your design to the contest <span aria-hidden="true">↗</span></>}
        </button>
      </div>
      {status === 'error' && <p className="d2-err" role="alert">Your entry could not be submitted. Please try again.</p>}
    </form>}
  </main>;
}
