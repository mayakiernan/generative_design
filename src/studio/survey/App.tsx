/** Stools v2: every stool on the home page; each stool goes Material → Form → Seat → Legs → Design, every step editable. */
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {asymmetricalLegs} from '../../stools2/engine';
import {initKernel} from '../../flatpack/region';
import contestStool from './contest-stool.jpg';
import contestCabinet from './contest-cabinet.jpg';
import {Mark} from '../ui/Shapes';
import {DesignStep} from './DesignStep';
import {ContestForm} from './ContestForm';
import {StrengthStep} from './StrengthStep';
import {CrossbarStep} from './CrossbarStep';
import {LegPlacementStep} from './LegPlacementStep';
import {FormStep, LegStep, MaterialStep, SeatStep} from './Steps';
import {completeStep, createDesign, go, removeDesign, stepHash, storageWorks, STEPS, update, useDesign, useDesigns, useRoute, type Design2, type Step} from './store';
import {Seen, wasSeen} from './walkthroughs';

const ready = initKernel({locateFile: () => wasmUrl});

/** Landing on the home page: on a browser's first visit a welcome pop-up, then the tip pointing at New stool, then a card on the example stools (once, like every walkthrough). */
type Welcome = 'popup' | 'examples' | 'tip' | null;
const WELCOMED = 'stools-survey.welcomed';
const firstVisit = () => { try { return !localStorage.getItem(WELCOMED); } catch { return true; } };

function Home({welcome, next, dismiss}: {welcome: Welcome; next: () => void; dismiss: () => void}) {
  const designs = useDesigns();
  useEffect(() => {
    if (!welcome) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') next(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [welcome, next]);
  const hasExamples = designs.some(d => d.id.startsWith('surveyexample'));
  useEffect(() => { if (welcome === 'examples' && !hasExamples) next(); }, [welcome, hasExamples, next]);
  return (
    <>
      <header className="d2-head">
        <h1>Stools</h1>
        <div className="d2-survey-start">
          <button type="button" className="d2-btn d2-btn-big d2-new-stool" onClick={() => {
            dismiss();
            const d = createDesign();
            go(stepHash(d.id, 'material'));
          }}>New stool</button>
          {welcome === 'tip' && <Seen w="home" />}
          {welcome === 'tip' && <aside className="d2-survey-welcome" aria-labelledby="survey-welcome-title">
            <h2 id="survey-welcome-title">Thanks for participating!</h2>
            <p>Click new stool to enter the contest.</p>
          </aside>}
        </div>
      </header>
      {!storageWorks() && <p className="d2-warn d2-project-notice" role="status">This browser is not keeping stools between visits, so they last only until the page closes.</p>}
      {designs.length > 0 && <ul className={'d2-home' + (welcome === 'examples' ? ' is-spotlight' : '')}>
        {designs.map(d => (
          <li key={d.id} className="d2-tile" data-example={d.id.startsWith('surveyexample') || undefined}>
            <a href={stepHash(d.id, d.step)}>
              <Thumb d={d} />
              <b>{d.name || 'Untitled stool'}</b>
              {d.id.startsWith('surveyexample') && <small className="d2-muted d2-example-style">
                {d.inputs.structure === 'crossed' ? 'Crossed' : d.inputs.structure === 'parallel' ? 'Parallel-leg' : 'Asymmetrical'}
              </small>}
            </a>
            <button type="button" className="d2-del" aria-label={`Delete ${d.name}`} onClick={() => { if (confirm(`Delete ${d.name}? This cannot be undone.`)) removeDesign(d.id); }}>×</button>
          </li>
        ))}
      </ul>}
      {(welcome === 'tip' || welcome === 'examples') && <button type="button" className="d2-survey-overlay" aria-label="Continue welcome walkthrough" onClick={next} />}
      {welcome === 'examples' && hasExamples && <AnchoredTip anchor=".d2-home [data-example]" scroll={false} above advance={next}>Explore the example stools below for ideas.</AnchoredTip>}
      {welcome === 'popup' && <div className="d2-survey-intro-shade" onClick={e => { if (e.target === e.currentTarget) next(); }}>
        <div className="d2-survey-intro" role="dialog" aria-modal="true" aria-labelledby="survey-intro-title">
          <h2 id="survey-intro-title">Welcome to the Stool Design Contest</h2>
          <img className="d2-home-intro-photo" src={contestStool} alt="Wooden stool with a scalloped seat and legs" />
          <button type="button" className="d2-btn d2-btn-big" autoFocus onClick={next}>Get Started <span aria-hidden="true">↗</span></button>
        </div>
      </div>}
    </>
  );
}

function Thumb({d}: {d: Design2}) {
  const path = (pts: [number, number][] | null) => pts ? `M${pts.map(([x, y]) => `${x.toFixed(2)} ${(-y).toFixed(2)}`).join('L')}Z` : '';
  return (
    <svg viewBox="-13 -19 26 20" className="d2-thumb" aria-hidden="true">
      {d.inputs.seat && <path d={path(d.inputs.seat)} transform="translate(-6.5 -12) scale(0.45)" />}
      {d.inputs.leg && <path d={path(d.inputs.leg)} transform="translate(6.5 0) scale(0.95)" />}
    </svg>
  );
}

function Rail({children}: {children?: React.ReactNode}) {
  return (
    <div className="d2-rail">
      {children}
      <a href="../" className="d2-mark-link" aria-label="Probable Pieces home"><Mark /></a>
    </div>
  );
}

function Stepper({d, step, onNameDone}: {d: Design2; step: Step; onNameDone: () => void}) {
  return (
    <nav className="d2-stepper" aria-label="Design steps" id="stool-workflow">
      <div className="d2-project-header">
        <a href="#/" className="d2-back"><span aria-hidden="true">↖</span>All stools</a>
        <input className="d2-name" value={d.name} placeholder="Name" title={d.name} onBlur={onNameDone} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} aria-label="Stool name" onChange={e => update(d.id, () => ({name: e.target.value}))} />
      </div>
      <ol>
        {STEPS.filter(s => s.id === 'crossbar' ? d.inputs.structure === 'parallel' : s.id === 'placement' ? d.inputs.structure === 'asymmetrical' : true).map(s => (
          <li key={s.id}>
            <a href={stepHash(d.id, s.id)} aria-current={s.id === step ? 'step' : undefined} onClick={() => update(d.id, () => ({step: s.id}))}>
              {s.label}
              {d.completedSteps?.includes(s.id) && <span className="d2-step-complete" role="img" aria-label="Completed" />}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

const SEAT_TIPS = [
  {anchor: 'preset', text: 'Use a preset shape.'},
  {anchor: 'freehand', text: 'Or draw freehand.'},
  {anchor: 'shapes', text: 'Or make a shape using shapes.'},
  {anchor: 'symmetry', text: 'Keep it symmetrical or not.'},
  {anchor: 'smoothing', text: 'Choose how much your drawing is smoothed.'},
  {anchor: 'close', text: 'Done? Close outline and go to leg design.'},
] as const;

function SeatTutorial({index, advance}: {index: number; advance: () => void}) {
  const tip = SEAT_TIPS[index];
  const box = useRef<HTMLButtonElement>(null);
  const overlay = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const popup = box.current;
    const main = popup?.parentElement;
    const shade = overlay.current;
    const selector = tip.anchor === 'preset' ? ' .d2-seg' : tip.anchor === 'smoothing' ? ' select' : '';
    const anchor = main?.querySelector(`[data-seat-tip="${tip.anchor}"]${selector}`)
      ?? main?.querySelector('.d2-next .d2-next-button');
    if (!popup || !main || !anchor || !shade) return;
    anchor.setAttribute('data-seat-spotlight', tip.anchor === 'preset' ? 'white' : 'blue');
    const position = () => {
      const area = main.getBoundingClientRect();
      const target = anchor.getBoundingClientRect();
      const x1 = target.left - area.left, x2 = target.right - area.left;
      const y1 = target.top - area.top, y2 = target.bottom - area.top;
      shade.style.setProperty('--seat-spotlight-mask',
        `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1}px ${y1}px, ${x2}px ${y1}px, ${x2}px ${y2}px, ${x1}px ${y2}px, ${x1}px ${y1}px)`);
      const lastLeft = area.width - popup.offsetWidth - 12;
      const beside = tip.anchor === 'preset' && target.right - area.left + 16 + popup.offsetWidth <= area.width - 12;
      const left = beside ? target.right - area.left + 16 : target.left - area.left;
      popup.style.left = `${Math.max(12, Math.min(lastLeft, left))}px`;
      popup.style.top = `${(beside ? target.top : target.bottom + 12) - area.top}px`;
      popup.dataset.beside = String(beside);
    };
    position();
    popup.focus({preventScroll: true});
    const observer = new ResizeObserver(position);
    observer.observe(main);
    observer.observe(anchor);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', position, true);
      anchor.removeAttribute('data-seat-spotlight');
    };
  }, [tip]);
  return <>
    <button ref={overlay} type="button" className="d2-survey-overlay d2-survey-seat-overlay" aria-label="Continue Seat walkthrough" tabIndex={-1} onClick={advance} />
    <button ref={box} type="button" className="d2-survey-tip d2-survey-seat-tip" onClick={advance} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); advance(); }
    }}>
      {index === 0 && <span className="d2-survey-seat-title">Seat Design</span>}
      <span className="d2-survey-seat-copy">{tip.text}
        {tip.anchor === 'freehand' && <svg viewBox="0 0 60 60" aria-hidden="true">
          <path d="M13 20C5 12 27 9 38 7S58 9 51 17 29 21 33 31 40 45 24 52 5 48 8 39 17 27 13 20Z" />
        </svg>}
        {tip.anchor === 'shapes' && <svg viewBox="0 0 60 60" aria-hidden="true">
          {[[29,14],[42,19],[47,32],[37,45],[24,47],[13,36],[15,23]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="10" />)}
        </svg>}
      </span>
    </button>
  </>;
}

const ASSEMBLE_TIPS = [
  {target: 'status', text: <>If your design is not buildable, you might need to go back and edit.</>},
  {target: 'sidebar', text: <>Just ugly?<br /><br />Go back and edit any part!</>},
  {target: 'chat', text: <>Want a different layout?<br /><br />Get assistance with the layout.</>},
  {target: 'strength', text: <>Ready to Go?<br /><br />Just check the strength and you’re nearly done!</>},
] as const;

/** A walkthrough card pointing at an element (the agent chat, the example stools): beside it when there is room on its left, else above it. Skipped when the element is not on the page. */
function AnchoredTip({anchor, advance, scroll = true, above = false, children}: {anchor: string; advance: () => void; scroll?: boolean; above?: boolean; children: React.ReactNode}) {
  const box = useRef<HTMLButtonElement>(null);
  const skip = useRef(advance);
  skip.current = advance;
  useLayoutEffect(() => {
    const tip = box.current, main = tip?.parentElement, chat = main?.querySelector<HTMLElement>(anchor);
    if (!tip || !main) return;
    if (!chat) { skip.current(); return; }
    if (scroll) chat.scrollIntoView({block: 'center'});
    const place = () => {
      const area = main.getBoundingClientRect(), target = chat.getBoundingClientRect();
      const beside = !above && target.left - area.left >= tip.offsetWidth + 40;
      tip.dataset.beside = String(beside);
      tip.style.top = `${(beside ? target.top : target.top - tip.offsetHeight - 16) - area.top}px`;
      // Above an element near the right edge (a next button), line the card up with its right side instead.
      const end = !beside && target.left - area.left + tip.offsetWidth > area.width - 12;
      tip.dataset.end = String(end);
      tip.style.left = `${beside ? target.left - area.left - tip.offsetWidth - 16 : end ? target.right - area.left - tip.offsetWidth : target.left - area.left}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, scroll, above]);
  return <button ref={box} type="button" className="d2-survey-tip d2-assemble-demo-tip d2-anchored-tip" onClick={advance}>{children}</button>;
}

function Editor({id, step, cutFiles, contest}: {id: string; step: Step; cutFiles?: boolean; contest?: boolean}) {
  const d = useDesign(id);
  const [collapsed, setCollapsed] = useState(false);
  // Each walkthrough starts finished once this browser has seen it (see walkthroughs.ts).
  const [materialTip, setMaterialTip] = useState(() => (wasSeen('material') ? 2 : 0));
  const [styleTip, setStyleTip] = useState(() => (wasSeen('style') ? 2 : 0));
  const [seatTip, setSeatTip] = useState(() => (wasSeen('seat') ? SEAT_TIPS.length : 0));
  const [assembleTip, setAssembleTip] = useState(() => (wasSeen('assemble') ? ASSEMBLE_TIPS.length : 0));
  const [crossbarTipDismissed, setCrossbarTipDismissed] = useState(() => wasSeen('crossbar'));
  const [legSetupSeen, setLegSetupSeen] = useState(() => wasSeen('legSetup'));
  const [strengthTip, setStrengthTip] = useState(() => (wasSeen('strength') ? 3 : 0));
  const [legsTipDismissed, setLegsTipDismissed] = useState(() => wasSeen('legs'));
  const example = id.startsWith('surveyexample');
  const tip = example ? null : step === 'material' && materialTip < 2
    ? (materialTip === 0 ? 'name' : 'materials')
    : step === 'form' && styleTip < 2 ? (styleTip === 0 ? 'style' : 'asymmetrical') : null;
  const advanceTip = () => {
    if (step === 'material') setMaterialTip(value => Math.min(value + 1, 2));
    if (step === 'form') setStyleTip(value => Math.min(value + 1, 2));
  };
  useEffect(() => { if (step === 'strength') window.scrollTo(0, 0); }, [step]);
  // The agent card scrolls down to the chat; the last card (Enter Contest) is at the top.
  useEffect(() => { if (strengthTip === 2) window.scrollTo(0, 0); }, [strengthTip]);
  // Once drawing starts the legs cards are done: Clear does not bring them back.
  const legStarted = !!d?.inputs.leg || !!d?.legDraft?.length;
  useEffect(() => { if (step === 'legs' && legStarted) { setLegsTipDismissed(true); setLegSetupSeen(true); } }, [step, legStarted]);
  if (!d) return <div className="d2-home-shell"><Rail /><main className="d2-main"><p className="d2-warn">That stool is not in this browser. <a href="#/">See all stools</a>.</p></main></div>;
  const showLegDemo = step === 'legs' && !example && !legsTipDismissed && !legStarted;
  const legSetupTip = showLegDemo && d.inputs.structure === 'asymmetrical' && !legSetupSeen;
  const advanceLegs = () => (legSetupTip ? setLegSetupSeen(true) : setLegsTipDismissed(true));
  const blocked = (step === 'design' || step === 'strength') && (!d.inputs.seat || !d.inputs.leg ||
    d.inputs.structure === 'asymmetrical' && asymmetricalLegs(d.inputs).some(leg => !leg.profile.outline || !leg.line));
  const contestHref = `${stepHash(d.id, 'design')}?view=contest`;
  if (contest && !blocked && !example) return (
    <div className="d2-home-shell">
      <Rail />
      <ContestForm d={d} />
    </div>
  );
  const assembleWalkthrough = step === 'design' && !blocked && !example && !cutFiles ? ASSEMBLE_TIPS[assembleTip] : undefined;
  const canShowStrength = !blocked && (!!d.layout || d.inputs.structure === 'asymmetrical');
  const showStrengthTip = step === 'strength' && canShowStrength && !example && strengthTip < 3;
  const advanceStrength = () => setStrengthTip(value => value + 1);
  const advanceAssemble = () => setAssembleTip(value => value + 1);
  return (
    <div className={collapsed ? 'd2-workspace is-collapsed' : 'd2-workspace'}>
      <Rail>
        <button type="button" className="d2-rail-toggle" aria-label={collapsed ? 'Show design steps' : 'Hide design steps'} aria-controls="stool-workflow" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          <span aria-hidden="true">{collapsed ? '›' : '‹'}</span>
        </button>
      </Rail>
      <aside className="d2-sidebar" hidden={collapsed}><Stepper d={d} step={step} onNameDone={() => { if (tip === 'name') setMaterialTip(1); }} /></aside>
      <main className="d2-main d2-survey-main" aria-label={STEPS.find(s => s.id === step)?.label}>
        {step === 'strength' && <header className="d2-strength-heading">
          <h1 className="d2-page-title">Strength</h1>
          {canShowStrength && !example &&
            <a className="d2-next-button d2-enter-contest" href={contestHref}><span aria-hidden="true">↖</span> Enter Contest</a>}
        </header>}
        {step !== 'strength' && step !== 'seat' && step !== 'legs' && step !== 'design' && step !== 'material' && <h1 className="d2-page-title">{STEPS.find(s => s.id === step)?.label}</h1>}
        {step === 'material' && <MaterialStep d={d} />}
        {step === 'form' && <FormStep d={d} />}
        {step === 'seat' && <SeatStep d={d} showDemo={!example && seatTip < SEAT_TIPS.length && !d.inputs.seat && !d.seatDraft?.length} />}
        {step === 'legs' && <>
          <LegStep d={d} showDemo={showLegDemo} />
          {showLegDemo && <>
            <Seen w={legSetupTip ? 'legSetup' : 'legs'} />
            <button type="button" className="d2-survey-overlay d2-legs-demo-overlay" aria-label="Dismiss Legs walkthrough" tabIndex={-1} onClick={advanceLegs} />
            <button type="button" className={`d2-survey-tip d2-legs-demo-tip${legSetupTip ? ' d2-legs-setup-tip' : ''}`} onClick={advanceLegs}>
              {legSetupTip ? <><span>Choose the number of legs you want.</span><span>And if they should match or each be original.</span></> : <>
              <strong>Design your legs!</strong>
              <span>You might need to edit them to be CNC-able.</span>
              <span>No sharp corners!</span></>}
            </button>
          </>}
        </>}
        {step === 'crossbar' && (d.inputs.structure === 'parallel' && d.inputs.leg
          ? <CrossbarStep d={d} />
          : <p className="d2-warn">Draw a parallel leg panel to use this step.</p>)}
        {step === 'crossbar' && d.inputs.structure === 'parallel' && d.inputs.leg && !example && !crossbarTipDismissed && <>
          <Seen w="crossbar" />
          <button type="button" className="d2-survey-overlay d2-crossbar-demo-overlay" aria-label="Dismiss Crossbar walkthrough" tabIndex={-1} onClick={() => setCrossbarTipDismissed(true)} />
          <button className="d2-survey-tip d2-crossbar-demo-tip" type="button" onClick={() => setCrossbarTipDismissed(true)}>
            <span>Choose whether you want a crossbar between the legs.</span>
            <span>You can also go back to choose a different style at any time!</span>
          </button>
        </>}
        {step === 'placement' && d.inputs.structure === 'asymmetrical' && <LegPlacementStep d={d} />}
        {step === 'design' && (blocked ? <p className="d2-warn">Finish the seat, legs, and any required placement lines first.</p> : <DesignStep key={d.id} d={d} openCutFiles={cutFiles} />)}
        {step === 'strength' && (!canShowStrength ? <p className="d2-warn">Design the stool first.</p> : <StrengthStep key={d.id} d={d} />)}
        {showStrengthTip && <>
          <Seen w="strength" />
          <button type="button" className="d2-survey-overlay d2-strength-demo-overlay" aria-label="Continue Strength walkthrough" tabIndex={-1} onClick={advanceStrength} />
          {strengthTip === 1 ? <AnchoredTip anchor=".d2-chat" advance={advanceStrength}>Not strong enough?<br /><br />Get assistance in making your design stronger.</AnchoredTip>
            : <button type="button" className={`d2-survey-tip d2-strength-demo-tip ${strengthTip === 0 ? 'd2-strength-tip-weight' : 'd2-strength-tip-enter'}`}
              onClick={advanceStrength}>{strengthTip === 0 ? 'Choose how much weight you want your stool to hold.' : 'Submit for Design Contest'}</button>}
        </>}
        {assembleWalkthrough && <>
          <Seen w="assemble" />
          <button className="d2-survey-overlay d2-assemble-demo-overlay" type="button" aria-label="Continue Assemble walkthrough" tabIndex={-1} onClick={advanceAssemble} />
          {assembleWalkthrough.target === 'chat' ? <AnchoredTip anchor=".d2-chat" advance={advanceAssemble}>{assembleWalkthrough.text}</AnchoredTip>
            : assembleWalkthrough.target === 'strength' ? <AnchoredTip anchor=".d2-panel .d2-next .d2-next-button" above advance={advanceAssemble}>{assembleWalkthrough.text}</AnchoredTip>
            : <button type="button" className={`d2-survey-tip d2-assemble-demo-tip d2-assemble-tip-${assembleWalkthrough.target}`}
              onClick={advanceAssemble}>{assembleWalkthrough.text}</button>}
        </>}
        {step === 'seat' && !example && seatTip < SEAT_TIPS.length &&
          <><Seen w="seat" /><SeatTutorial index={seatTip} advance={() => setSeatTip(value => value + 1)} /></>}
        {tip && <>
          <Seen w={tip === 'name' || tip === 'materials' ? 'material' : 'style'} />
          <button type="button" className="d2-survey-overlay" aria-label="Continue walkthrough"
            onPointerDown={e => { if (tip === 'name') e.preventDefault(); }} onClick={advanceTip} />
          <aside className={`d2-survey-tip d2-survey-tip-${tip}`} aria-label="Walkthrough">
            {tip === 'name' && <p>Name your design here if you want too!</p>}
            {tip === 'materials' && <>
              <p>This is where you upload details about any scrap wood you have on hand.</p>
              <p>As a contest participant, feel free to skip this step. If you win, we have some nice found maple to use!</p>
              <img className="d2-material-tip-photo" src={contestCabinet} alt="Reclaimed wooden cabinet" />
              <button type="button" className="d2-btn d2-btn-go d2-material-tip-next" onClick={() => {
                setMaterialTip(2);
                completeStep(d.id, 'material', 'form');
              }}>Head to Style <span aria-hidden="true">↗</span></button>
            </>}
            {tip === 'style' && <p>Choose your stool style. You can change it anytime and your design will update.</p>}
            {tip === 'asymmetrical' && <p>An asymmetrical design gives you the most control, but it takes longer. <strong>Be warned!</strong></p>}
          </aside>
        </>}
      </main>
    </div>
  );
}

export function Stools2App() {
  const route = useRoute();
  const [welcome, setWelcome] = useState<Welcome>(route.page !== 'home' ? null : firstVisit() ? 'popup' : wasSeen('home') ? null : 'tip');
  useEffect(() => { if (welcome === 'popup') try { localStorage.setItem(WELCOMED, '1'); } catch { /* storage blocked: shown again next visit */ } }, [welcome]);
  const nextWelcome = useCallback(() => setWelcome(w => (w === 'popup' ? 'tip' : w === 'tip' ? 'examples' : null)), []);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { ready.then(() => setOk(true), e => setErr(String(e))); }, []);
  return (
    <div className="st d2">
      {ok && route.page !== 'home' ? <Editor key={route.id} id={route.id} step={route.step} cutFiles={route.cutFiles} contest={route.contest} /> : (
        <div className="d2-home-shell">
          <Rail />
          <main className="d2-overview">
            {err ? <p className="d2-warn d2-project-notice" role="alert">The geometry engine did not load: {err}</p> : !ok ? <p className="d2-muted d2-project-notice" role="status">Loading…</p> : <Home welcome={welcome} next={nextWelcome} dismiss={() => setWelcome(null)} />}
          </main>
        </div>
      )}
    </div>
  );
}
