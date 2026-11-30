import {useEffect, useMemo, useRef, useState} from 'react';
import {Mark} from '../ui/Shapes';
import {BottleStudio} from './BottleStudio';
import {SketchPad} from './SketchPad';
import {silhouette, type Point} from './vendor/fit.mjs';
import type {Rulebook} from './vendor/model.mjs';
import {loadDataset} from './data';
import {designOf, designKeyOf, migrateDraft, qaState, qaSummary, withQa, stageOf, DEFAULT_CAPACITY, type Draft} from './flow';
import {QAReport, profilePath} from './QAReport';
import {TeamReview} from './TeamReview';
import {TechPack} from './TechPack';
import {Factory} from './Factory';

const seasons = ['Spring 2029 · Japan', 'Winter 2029', 'Summer ’29 · India', 'Summer ’29 · APAC'];
const authors = ['Andrew', 'Maya', 'Andrew'];
const draftsKey = 'slot-studio-bottle-projects-v1';

type Screen = 'projects' | 'concepts' | 'intent' | 'drawing' | 'assessment' | 'space' | 'qa' | 'review' | 'techpack' | 'factory';
type Drafts = Record<string, Draft>;

function readDrafts(): Drafts {
  try {
    const raw: Drafts = JSON.parse(localStorage.getItem(draftsKey) ?? '{}') ?? {};
    return Object.fromEntries(Object.entries(raw).map(([id, d]) => [id, migrateDraft(d)]));
  } catch {
    return {};
  }
}

export function BottleProjects() {
  const [screen, setScreen] = useState<Screen>(() => location.hash.startsWith('#space') ? 'space' : 'projects');
  const [project, setProject] = useState(1);
  const [factoryFrom, setFactoryFrom] = useState<Screen>('projects');
  const [concept, setConcept] = useState(0);
  const [drafts, setDrafts] = useState(readDrafts);
  const latestDrafts = useRef(drafts);
  // each concept's edits on the design page this visit, newest last, so Undo steps back through them
  const editHistory = useRef<Record<string, Draft[]>>({});
  const [, setHistorySize] = useState(0);
  const [panel, setPanel] = useState<'Concepts' | 'Trends' | 'Constraints' | 'On the Market' | 'QA Tests'>(() => location.hash.startsWith('#space') ? 'On the Market' : 'Concepts');
  const [collapsed, setCollapsed] = useState(false);
  const [qaSidebar, setQaSidebar] = useState<HTMLDivElement | null>(null);
  const [saveError, setSaveError] = useState('');
  const [renameValue, setRenameValue] = useState<string | null>(null);
  const [book, setBook] = useState<Rulebook | null>(null);
  const needsBook = screen === 'assessment' || screen === 'drawing' || screen === 'space' || screen === 'concepts' || screen === 'qa' || screen === 'review' || screen === 'techpack' || screen === 'factory';
  useEffect(() => { if (needsBook && !book) loadDataset().then(d => setBook(d.rulebook)); }, [needsBook, book]);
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

  /**
   * An edit to the design (strokes, capacity, which design is used), remembered so Undo can step
   * back. QA stays with each design, so nothing here clears it; a saved-for-review flag is dropped
   * only when the design itself changes.
   */
  function editDraft(id: string, apply: (draft: Draft) => Draft) {
    const before = latestDrafts.current[id] ?? {strokes: [], trends: {}, reviewed: false};
    const stack = (editHistory.current[id] ??= []);
    stack.push(before);
    if (stack.length > 60) stack.shift();
    setHistorySize(n => n + 1);
    updateDraft(id, current => {
      const next = apply(current);
      return designKeyOf(next) === designKeyOf(current) ? next : {...next, reviewed: false};
    });
  }

  /** Steps back one edit; with none this visit, stops using a chosen design, else removes the last stroke. */
  function undoDraft(id: string) {
    const prev = editHistory.current[id]?.pop();
    setHistorySize(n => n + 1);
    updateDraft(id, current => {
      if (prev) return {...current, strokes: prev.strokes, capacity: prev.capacity, chosen: prev.chosen, chosenLabel: prev.chosenLabel, reviewed: prev.reviewed};
      if (current.chosen) return {...current, chosen: undefined, chosenLabel: undefined};
      return {...current, strokes: current.strokes.slice(0, -1)};
    });
  }

  function navigate(next: Screen) {
    setScreen(next);
    if (next === 'qa') setCollapsed(false);
    setPanel(next === 'space' ? 'On the Market' : next === 'qa' ? 'QA Tests' : 'Concepts');
    if (next === 'space') {
      const designKey = designKeyOf(draft);
      if ((read || draft?.chosen) && draft?.marketReviewedKey !== designKey) {
        updateDraft(key, current => ({...current, marketReviewedKey: designKey}));
      }
    }
    setRenameValue(null);
    if (next === 'space') history.replaceState(null, '', '#space');
    else if (location.hash.startsWith('#space')) history.replaceState(null, '', location.pathname + location.search);
    window.scrollTo(0, 0);
  }

  function openFactory() {
    setFactoryFrom(screen);
    navigate('factory');
  }

  function openKey(id: string, next: Screen) {
    const [p, c] = id.split(':').map(Number);
    setProject(p);
    setConcept(c);
    navigate(next);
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
  // each concept's design, drawn on its card (worked out only while the concepts page shows)
  const cardDesigns = useMemo(() => (screen === 'concepts' && book
    ? authors.map((_, index) => { const d = drafts[project + ':' + index]; return d?.strokes?.length ? designOf(d, book) : null; })
    : []), [screen, book, drafts, project]); // eslint-disable-line react-hooks/exhaustive-deps
  // a concept opens on its sketch page until it has a sketch, then on its design page
  const conceptCards = authors.map((author, index) => {
    const d = drafts[project + ':' + index];
    const stage = stageOf(d);
    const design = cardDesigns[index];
    return (
      <button type="button" key={index} className={'bp-card' + (design ? ' bp-card-has-design' : '')} onClick={() => {setConcept(index); navigate(d?.strokes?.length ? 'assessment' : 'drawing');}}>
        {design && <svg className="bp-card-shape" viewBox="0 0 100 200" aria-hidden="true"><path d={profilePath(design.prof, 100, 200)} /></svg>}
        {conceptName(index)}<small>By {author}</small>
        <span className="bp-stage">{stage}</span>
      </button>
    );
  });
  // Drawing replaces a chosen design with the sketch; QA stays with each design, and Undo brings the last one back.
  const setStrokes = (next: Point[][]) => editDraft(key, current => ({...current, strokes: next, chosen: undefined, chosenLabel: undefined}));
  const canUndo = !!editHistory.current[key]?.length || !!draft?.chosen || !!draft?.strokes.length;
  const workspace = screen === 'drawing' || screen === 'assessment' || screen === 'space' || screen === 'review' || screen === 'qa';
  const qa = qaSummary(draft);
  const activeDesign = useMemo(() => book && workspace ? designOf(draft, book) : null, [draft, book, workspace]);
  const steps = [
    {screen: 'drawing', label: 'Design', status: ''},
    {screen: 'assessment', label: 'Manufacturable', status: activeDesign?.ev.canMake ? 'Passed' : 'In review', prerequisite: 'Make a design to assess manufacturability.'},
    {screen: 'qa', label: 'QA Checks', status: qa.allPassed ? 'Passed' : 'In review', prerequisite: 'Make a design to run QA checks.'},
    {screen: 'space', label: 'Market Landscape', status: draft?.marketReviewedKey && draft.marketReviewedKey === designKeyOf(draft) ? 'Reviewed' : 'In review', prerequisite: 'Make a design to compare it to the market.'},
    {screen: 'review', label: 'Team Review', status: draft?.reviewed ? 'Added' : 'Unsaved'},
    {screen: 'factory', label: 'Finalized', status: ''},
    {screen: 'concepts', label: seasons[project].split(' · ')[0].replace('2029', '’29'), status: seasons[project].split(' · ')[1]},
  ] as const;

  function jumpToStep(step: typeof steps[number]) {
    if ('prerequisite' in step && !read && !draft?.chosen) {
      window.alert(step.prerequisite);
      return;
    }
    if (step.screen === 'qa' && activeDesign && !activeDesign.ev.canMake && !qa.allPassed) {
      window.alert('Choose a buildable design in Manufacturability before running QA checks.');
      return;
    }
    if (step.screen === 'factory') {
      openFactory();
      return;
    }
    navigate(step.screen);
  }

  const workflowSteps = (
    <div className="bp-concepts bp-workflow-steps" role="navigation" aria-label="Design process">
      {steps.map(step => (
        <button key={step.screen} type="button" aria-current={screen === step.screen ? 'step' : undefined}
          aria-label={step.screen === 'concepts' ? 'Return to concepts for ' + seasons[project] : undefined} onClick={() => jumpToStep(step)}>
          <span className="bp-step-label">{step.screen === 'concepts' && <span className="bp-step-arrow" aria-hidden="true">↖</span>}{step.label}</span>{step.status && <small>{step.status}</small>}
        </button>
      ))}
    </div>
  );
  const nameOf = (id: string) => drafts[id]?.name || 'Concept ' + (Number(id.split(':')[1]) + 1);
  const reviewItems = authors.map((author, index) => ({key: project + ':' + index, author}))
    .filter(x => drafts[x.key]?.reviewed)
    .map(x => ({...x, name: nameOf(x.key), draft: drafts[x.key], design: book ? designOf(drafts[x.key], book) : null}));
  const factoryRows = Object.keys(drafts).filter(id => drafts[id]?.sentAt).map(id => {
    const [p, c] = id.split(':').map(Number);
    return {key: id, name: nameOf(id), season: seasons[p] ?? '', author: authors[c] ?? '', draft: drafts[id], design: book ? designOf(drafts[id], book) : null};
  });

  return (
    <div className="bp">
      {saveError && <p className="bp-message" role="status">{saveError}</p>}
      {screen === 'projects' && (
        <main className="bp-projects">
          <div className="bp-rail">{logo}</div>
          <h1>Bottle<br />Projects</h1>
          <nav aria-label="Seasonal projects">{seasonTabs}<button type="button" className="bp-factory-tab" onClick={openFactory}>Factory</button></nav>
          {/* out of Bottles, back to the rest of the site (home, blog, Possible Pieces); relative, so it works at /bottles/ and /studio/bottles/ */}
          <a className="bp-season-back bp-site-back" href="../" aria-label="Back to the studio home"><span aria-hidden="true">↖</span>Studio</a>
        </main>
      )}
      {(screen === 'concepts' || screen === 'intent') && <>
        <header className={'bp-header' + (screen === 'intent' ? ' bp-intent-header' : '')}>
          {logo}
          {screen === 'concepts' && <nav aria-label="Seasonal projects">{seasonTabs}</nav>}
        </header>
        {screen === 'concepts' ? <main>
          <div className="bp-hero bp-concepts-hero"><h1>Concepts</h1><span className="bp-hero-actions">
            <button type="button" className="bp-team" onClick={() => navigate('review')}>Team review <span aria-hidden="true">↗</span></button>
            <button type="button" className="bp-team" onClick={openFactory}>Factory <span aria-hidden="true">↗</span></button>
          </span></div>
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
        <div className={'bp-workspace' + (screen === 'drawing' ? ' bp-sketch-workspace' : screen === 'qa' ? ' bp-qa-workspace' : '') + (collapsed ? ' bp-is-collapsed' : '')}>
          <div className="bp-rail">
            <button type="button" className="bp-arrow" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '→' : '←'}</button>
            {logo}
          </div>
          <aside className="bp-side" hidden={collapsed}>
            <nav aria-label="Workspace panels">
              {(['Concepts', screen === 'space' ? 'On the Market' : screen === 'assessment' ? 'Constraints' : screen === 'qa' ? 'QA Tests' : 'Trends'] as const).map(item => (
                <button key={item} type="button" aria-pressed={panel === item} onClick={() => setPanel(item)}>
                  <span title={item === 'Concepts' ? conceptName(concept) : undefined}>{item === 'Concepts' ? conceptName(concept) : item}</span>
                </button>
              ))}
            </nav>
            {panel === 'Concepts' && workflowSteps}
            {panel === 'Trends' && <div className="bp-trends">{authors.map((_, index) => trendCard(index))}</div>}
            {screen === 'space' && <div hidden={panel !== 'On the Market'}>
              <div className="bp-market-head">
                <p>Existing bottles sold today, closest to your design</p>
              </div>
              <div id="bp-market" />
            </div>}
            {screen === 'qa' && panel === 'QA Tests' && <div className="bq-tests" ref={setQaSidebar} />}
            <div id="bp-constraints" />
          </aside>
          {screen === 'drawing' && <main className="bp-drawing">
            <SketchPad key={key} mode="drawing" strokes={strokes ?? []} read={read} setStrokes={setStrokes} onAssess={() => navigate('assessment')} />
          </main>}
          {(screen === 'assessment' || screen === 'space') && <BottleStudio key={key} screen={screen} strokes={strokes ?? []}
            setStrokes={setStrokes}
            showConstraints={!collapsed && panel === 'Constraints'}
            saved={draft?.reviewed ?? false} onReview={() => navigate('review')}
            onSendForReview={() => {
              updateDraft(key, current => ({...current, reviewed: true}));
              navigate('review');
            }}
            onUndo={() => undoDraft(key)} canUndo={canUndo}
            capacity={draft?.capacity ?? DEFAULT_CAPACITY}
            setCapacity={ml => editDraft(key, current => ({...current, capacity: ml}))}
            chosen={draft?.chosen} chosenLabel={draft?.chosenLabel}
            onUse={(p, label) => editDraft(key, current => ({...current, chosen: p, chosenLabel: label}))}
            onQA={() => navigate('qa')} qaDone={qa.allPassed} neckMm={qaState(draft).neckMm} />}
          {screen === 'review' && <TeamReview season={seasons[project]} items={reviewItems}
            onVote={id => updateDraft(id, current => ({...current, voted: !current.voted}))}
            onSend={id => openKey(id, 'techpack')} onEdit={id => openKey(id, 'assessment')} book={book} />}
          {screen === 'qa' && <QAReport testsPanel={qaSidebar} design={activeDesign} title={conceptName(concept)}
            runs={qaState(draft).runs} neckMm={qaState(draft).neckMm}
            onRun={(id, outcome) => updateDraft(key, current => withQa(current, q => ({...q, runs: {...q.runs, [id]: outcome}})))}
            onSaveChange={mm => updateDraft(key, current => withQa(current, q => ({...q, neckMm: mm, runs: {...q.runs, heat: 'pass'}})))}
            onClose={() => navigate('assessment')} />}
        </div>
      )}
      {screen === 'techpack' && <TechPack title={conceptName(concept)} design={book ? designOf(draft, book) : null} draft={draft} logo={logo}
        onBack={() => navigate('review')} onFactory={openFactory}
        onSend={() => updateDraft(key, current => ({...current, sentAt: new Date().toISOString()}))} />}
      {screen === 'factory' && <Factory rows={factoryRows} logo={logo} book={book}
        back={factoryFrom === 'projects' ? 'Bottle projects' : factoryFrom === 'techpack' ? 'Tech pack' : factoryFrom === 'review' ? 'Team review' : seasons[project]}
        onBack={() => navigate(factoryFrom === 'factory' ? 'projects' : factoryFrom)}
        onApprove={id => updateDraft(id, current => ({...current, approved: true}))} onOpen={id => openKey(id, 'techpack')} />}
    </div>
  );
}
