import {useMemo, useRef, useState} from 'react';
import {Mark} from '../ui/Shapes';
import {BottleStudio} from './BottleStudio';
import {SketchPad} from './SketchPad';
import {silhouette, type Point} from './vendor/fit.mjs';

const seasons = ['Spring 2029 · Japan', 'Winter 2029', 'Summer ’29 · India', 'Summer ’29 · APAC'];
const authors = ['Andrew', 'Maya', 'Andrew'];
const draftsKey = 'slot-studio-bottle-projects-v1';

type Screen = 'projects' | 'concepts' | 'intent' | 'drawing' | 'assessment' | 'space';
type Draft = {name?: string; strokes: Point[][]; trends: Record<number, string>; reviewed: boolean};
type Drafts = Record<string, Draft>;

function readDrafts(): Drafts {
  try {
    return JSON.parse(localStorage.getItem(draftsKey) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

export function BottleProjects() {
  const [screen, setScreen] = useState<Screen>(() => location.hash.startsWith('#space') ? 'space' : 'projects');
  const [project, setProject] = useState(1);
  const [concept, setConcept] = useState(0);
  const [drafts, setDrafts] = useState(readDrafts);
  const latestDrafts = useRef(drafts);
  const [panel, setPanel] = useState<'Concepts' | 'Trends' | 'Constraints'>('Concepts');
  const [collapsed, setCollapsed] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [renameValue, setRenameValue] = useState<string | null>(null);
  const key = project + ':' + concept;
  const draft = drafts[key];
  const conceptName = (index: number) => drafts[project + ':' + index]?.name || 'Concept ' + (index + 1);
  const strokes = draft?.strokes;
  const read = useMemo(() => silhouette(strokes ?? []), [strokes]);

  function updateDraft(id: string, apply: (draft: Draft) => Draft) {
    const previous = latestDrafts.current;
    const next = {...previous, [id]: apply(previous[id] ?? {strokes: [], trends: {}, reviewed: false})};
    latestDrafts.current = next;
    setDrafts(next);
    try {
      localStorage.setItem(draftsKey, JSON.stringify(next));
      setSaveError('');
    } catch {
      setSaveError('Your latest changes could only be saved in this tab.');
    }
  }

  function navigate(next: Screen) {
    setScreen(next);
    setPanel('Concepts');
    setRenameValue(null);
    if (next === 'space') history.replaceState(null, '', '#space');
    else if (location.hash.startsWith('#space')) history.replaceState(null, '', location.pathname + location.search);
    window.scrollTo(0, 0);
  }

  function selectProject(index: number) {
    setProject(index);
    setConcept(0);
    navigate('concepts');
  }

  function trendCard(index: number) {
    const source = draft?.trends[index];
    return (
      <label key={index} className="bp-card bp-upload">
        {source ? <img src={source} alt={'Trend reference ' + (index + 1)} /> : <span>Upload trend<br />intent</span>}
        <input type="file" accept="image/*" aria-label={'Upload trend reference ' + (index + 1)} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result !== 'string') return;
            const trend = reader.result;
            updateDraft(key, current => ({...current, trends: {...current.trends, [index]: trend}}));
          };
          reader.onerror = () => setSaveError('This trend reference could not be opened.');
          reader.readAsDataURL(file);
        }} />
      </label>
    );
  }

  const logo = <button type="button" className="bp-logo" aria-label="Bottle projects" onClick={() => navigate('projects')}><Mark /></button>;
  const seasonTabs = seasons.map((season, index) => (
    <button type="button" key={season} aria-current={project === index && screen !== 'projects' ? 'page' : undefined} onClick={() => selectProject(index)}>{season}</button>
  ));
  const conceptCards = authors.map((author, index) => (
    <button type="button" key={index} className="bp-card" onClick={() => {setConcept(index); navigate('intent');}}>
      {conceptName(index)}<small>By {author}</small>
    </button>
  ));
  const setStrokes = (next: Point[][]) => updateDraft(key, current => ({...current, strokes: next, reviewed: false}));
  const workspace = screen === 'drawing' || screen === 'assessment' || screen === 'space';

  return (
    <div className="bp">
      {saveError && <p className="bp-message" role="status">{saveError}</p>}
      {screen === 'projects' && (
        <main className="bp-projects">
          <div className="bp-rail">{logo}</div>
          <h1>Bottle<br />Projects</h1>
          <nav aria-label="Seasonal projects">{seasonTabs}</nav>
        </main>
      )}
      {(screen === 'concepts' || screen === 'intent') && <>
        <header className={'bp-header' + (screen === 'intent' ? ' bp-intent-header' : '')}>
          {logo}
          {screen === 'concepts' && <nav aria-label="Seasonal projects">{seasonTabs}</nav>}
        </header>
        {screen === 'concepts' ? <main>
          <div className="bp-hero"><h1>Concepts</h1></div>
          <div className="bp-grid">{conceptCards}</div>
        </main> : <main className="bp-intent">
          <div className="bp-hero">
            <button type="button" className="bp-season-back" aria-label={'Back to concepts for ' + seasons[project]} onClick={() => navigate('concepts')}>
              <span aria-hidden="true">↖</span>{seasons[project]}
            </button>
            <div className="bp-intent-title">
              <h1>{conceptName(concept)}</h1>
              {renameValue === null ? (
                <button type="button" className="bp-rename" onClick={() => setRenameValue(conceptName(concept))}>[Rename]</button>
              ) : (
                <form className="bp-rename-form" onSubmit={event => {
                  event.preventDefault();
                  const name = renameValue.trim();
                  if (!name) return;
                  updateDraft(key, current => ({...current, name}));
                  setRenameValue(null);
                }}>
                  <input autoFocus aria-label="Concept name" maxLength={60} required value={renameValue}
                    onChange={event => setRenameValue(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Escape') setRenameValue(null); }} />
                  <button type="submit">Save</button>
                  <button type="button" onClick={() => setRenameValue(null)}>Cancel</button>
                </form>
              )}
            </div>
          </div>
          <div className="bp-grid">{authors.map((_, index) => trendCard(index))}</div>
          <div className="bp-next"><button type="button" onClick={() => navigate('drawing')}>Start sketching →</button></div>
        </main>}
      </>}
      {workspace && (
        <div className={'bp-workspace' + (screen === 'drawing' ? ' bp-sketch-workspace' : '') + (collapsed ? ' bp-is-collapsed' : '')}>
          <div className="bp-rail">
            <button type="button" className="bp-arrow" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '→' : '←'}</button>
            {logo}
          </div>
          <aside className="bp-side" hidden={collapsed}>
            <nav aria-label="Workspace panels">
              {(['Concepts', screen === 'drawing' ? 'Trends' : 'Constraints'] as const).map(item => (
                <button key={item} type="button" aria-pressed={panel === item} onClick={() => setPanel(item)}>{item}</button>
              ))}
            </nav>
            {panel === 'Concepts' && <div className="bp-concepts">
              {authors.map((author, index) => (
                <button key={index} type="button" aria-current={concept === index ? 'true' : undefined} onClick={() => setConcept(index)}>
                  {conceptName(index)}<small>By {author}</small>
                </button>
              ))}
            </div>}
            {panel === 'Trends' && <div className="bp-trends">{authors.map((_, index) => trendCard(index))}</div>}
            <div id="bp-constraints" />
          </aside>
          {screen === 'drawing' && <main className="bp-drawing">
            <SketchPad key={key} mode="drawing" strokes={strokes ?? []} read={read} setStrokes={setStrokes} onAssess={() => navigate('assessment')} />
          </main>}
          {(screen === 'assessment' || screen === 'space') && <BottleStudio key={key} screen={screen} strokes={strokes ?? []}
            setStrokes={setStrokes} onBack={() => navigate(screen === 'space' ? 'assessment' : 'drawing')}
            onSpace={() => navigate('space')} showConstraints={!collapsed && panel === 'Constraints'}
            onSave={() => updateDraft(key, current => ({...current, reviewed: true}))} saved={draft?.reviewed ?? false} />}
        </div>
      )}
    </div>
  );
}
