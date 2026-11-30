import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {Timeline} from './Timeline';
import {BY_ID, D, ROLE, type Coverage, type Role} from './process';
import {meta} from './meta';
import './story.css';

// Every screen is a capture of the Bottles page as deployed (build c9bfc95), walked through one concept.
const MEDIA = import.meta.glob('./media/*.{webp,mp4}', {query: '?url', import: 'default', eager: true}) as Record<string, string>;
const media = (file: string) => MEDIA[`./media/${file}`];

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query), change = () => setOn(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}
const NARROW = '(max-width: 899px)';
const STILL = '(prefers-reduced-motion: reduce)';

/** The step crossing a line across the viewport (the middle; lower down on phones, under the sticky stage). */
function useActiveStep(): [number, (i: number) => (el: HTMLElement | null) => void] {
  const [active, setActive] = useState(0);
  const els = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    const m = matchMedia(NARROW);
    let io: IntersectionObserver | null = null;
    const watch = () => {
      io?.disconnect();
      io = new IntersectionObserver(entries => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
      }, {rootMargin: m.matches ? '-72% 0px -27% 0px' : '-50% 0px -49% 0px'});
      els.current.forEach(el => el && io!.observe(el));
    };
    watch();
    m.addEventListener('change', watch);
    return () => { m.removeEventListener('change', watch); io?.disconnect(); };
  }, []);
  return [active, i => el => { els.current[i] = el; }];
}

const centreOf = (ids: string[]) => {
  const xs = ids.map(id => BY_ID[id].x);
  return (Math.min(...xs) + Math.max(...xs) + D) / 2;
};

function Role({role}: {role: Role}) {
  return <span className="ob-role"><i style={{background: ROLE[role].fill}} />{ROLE[role].name}</span>;
}
const rolesOf = (ids: string[]) => [...new Set(ids.map(id => BY_ID[id].role))];

// ---------- part 1: the process today, filling in one step at a time ----------

/** A card: the timeline steps it adds, its text, and a rough time for those steps. */
interface Today { ids: string[]; text: string; time: string }
const TODAY: Today[] = [
  {ids: ['brief'], time: "about 2 to 4 weeks",
    text: "It starts with a brief. The category leads go through trend reports and sales data and write up what's hot this season."},
  {ids: ['sketch', 'pick'], time: "about 2 to 4 weeks",
    text: "Designers sketch ideas for the brief. The team picks which ones to develop, and an engineer will take a look and flag early issues."},
  {ids: ['cad', 'select', 'check', 'update'], time: "about 1 to 2 months",
    text: "One or two of those get modeled in CAD, and sometimes 3D printed. The team chooses which to go ahead with, and an engineer will check whether they're likely to pass quality tests. The designer makes changes if they're needed."},
  {ids: ['quote', 'estimate', 'flag', 'cost'], time: "about 2 to 4 weeks",
    text: "This is where the factory gets involved. The engineer sends the finished CAD files to a factory for a quote. The factory works out what the tooling and production will cost and may flag tooling problems. With that number, the team decides whether to keep going."},
  {ids: ['dfm', 'challenges', 'look', 'molds'], time: "about 2 to 3 months",
    text: "Before any molds are made, the engineer and the factory work out what tooling is needed and what has to change. If a change affects how the bottle looks, the designer comes back in. Building the molds usually takes one to two months."},
  {ids: ['t1', 't1test', 't2', 'retest', 't3', 'repeat'], time: "about 2 to 4 months",
    text: "Then come the samples. The factory makes the first set with the new molds (T1), the engineer measures and tests it, and the fixes go back for T2 and T3. Some bottles go through six or seven rounds."},
  {ids: ['signoff', 'reference', 'finish', 'pitch', 'production'], time: "about 2 to 3 months",
    text: "When a sample finally passes, the engineer signs it off and the factory keeps it as the reference for quality checks. A finish designer works on colors, finishes and graphics, the category leads pitch the options to buyers and the factory starts making bottles to match."},
];

function TodayPart() {
  const narrow = useMedia(NARROW);
  const [active, ref] = useActiveStep();
  const reducedMotion = useMedia(STILL);
  const toolingStep = useRef<HTMLDivElement>(null);
  const [toolingProgress, setToolingProgress] = useState(0);
  useEffect(() => {
    const measure = () => {
      const bounds = toolingStep.current?.getBoundingClientRect();
      if (!bounds) return;
      const trigger = window.innerHeight * (narrow ? 0.72 : 0.5);
      const progress = Math.max(0, Math.min(1, (trigger - bounds.top) / (bounds.height * 0.78)));
      setToolingProgress(reducedMotion ? Number(progress >= 0.5) : progress);
    };
    measure();
    window.addEventListener('scroll', measure, {passive: true});
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [narrow, reducedMotion]);
  const step = TODAY[toolingProgress > 0 ? TODAY.length - 1 : active];
  const shown = new Set(TODAY.slice(0, active + 1).flatMap(s => s.ids));
  return (
    <section className="ob-scrolly ob-today" aria-label="The process today"
      style={{'--ob-overview-expansion': Math.max(0, (toolingProgress - 0.55) / 0.45)} as CSSProperties}>
      <div className="ob-stage">
        <Timeline mode={narrow ? 'short' : 'full'} shown={toolingProgress > 0 ? undefined : shown} active={toolingProgress > 0 ? undefined : new Set(step.ids)}
          toolingProgress={toolingProgress}
          camera={{cx: centreOf(step.ids), span: narrow ? 600 : 900}}
          label="The bottle development timeline: category leads, designers, the team and engineers above the line, the factory below it." />
        {toolingProgress === 1 && (
          <aside className="ob-card ob-tool-key" aria-label="Tool marker key">
            <p className="ob-text">Specialized 3D software makes up a sizable part of the process.</p>
            <ul className="ob-tool-key-markers">
              <li><i aria-hidden="true" />Other tools</li>
              <li><i className="ob-tool-key-outline" aria-hidden="true" />3D and simulation tools</li>
            </ul>
          </aside>
        )}
      </div>
      <div className="ob-steps">
        {TODAY.map((s, i) => (
          <div key={i} ref={ref(i)} data-i={i} className={'ob-step' + (i === active && toolingProgress === 0 ? ' on' : '')}>
            <div className="ob-card">
              <p className="ob-roles">{rolesOf(s.ids).map(r => <Role key={r} role={r} />)}</p>
              <p className="ob-text">{s.text}</p>
              <p className="ob-time">Estimated time: {s.time}</p>
            </div>
          </div>
        ))}
        <div className="ob-step ob-tooling-step on" ref={toolingStep}>
          <div className="ob-card">
            <p className="ob-text">Each step in the process uses a different tool, or software. Often requiring specialized expertise.</p>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------- part 2: the tool, screen by screen ----------

/** image: a still (and the clip's poster); video: a clip shown instead, shared by the steps that name it. */
/** contain: a close-up of part of a screen, shown whole and centred in the frame instead of filling it. */
interface Screen { image: string; video?: string; contain?: boolean; alt: string; title: string; text: string; note?: string; takes: [string, Coverage][] }
const SCREENS: Screen[] = [
  {image: 'concepts', title: 'Projects and concepts', takes: [['brief', 'part']],
    alt: 'The Concepts page for Spring 2029 · Japan: three concept cards with their outlines, one sent for quote and two saved for review.',
    text: "Work is set up by season, with a project for each season and market and concepts inside it."},
  {image: 'sketch', title: 'Sketch', takes: [['sketch', 'in'], ['brief', 'part']],
    alt: 'The sketch pad with a waisted bottle outline drawn on it, and buttons to clear, upload a drawing or check manufacturability.',
    text: "The designer draws the outline of the bottle, or uploads a drawing and the tool traces it."},
  {image: 'verdict', title: 'Can it be made?', takes: [['pick', 'in'], ['cad', 'in'], ['check', 'part'], ['flag', 'part']],
    alt: "The sketch beside a 3D steel bottle, flagged: Can't be made. Necking down to this mouth takes 7 passes; 6 is the most.",
    text: "One click turns the sketch into a double-wall stainless bottle at whatever capacity you set, in 3D. The forming rules run on it straight away and again every time you add a line. This one can't be made: the neck is too narrow. Normally that would come up when an engineer looked at the sketches or the CAD. Here it shows up while the designer is still drawing."},
  {image: 'rules', title: "The engineer's rules", takes: [['check', 'part'], ['challenges', 'part'], ['flag', 'part']],
    alt: 'The Constraints panel listing forming and tooling rules, each with a limit, a note and a source.',
    text: "These are the rules behind that verdict: how much the body can bulge, the thinnest the wall can get after forming, how many passes a neck can take, the draw stages and the vacuum gap."},
  {image: 'fits', contain: true, title: 'Closest buildable', takes: [['update', 'in'], ['cad', 'in']],
    alt: 'The closest buildable row: the first seven of 20 designs that pass every rule, each drawn over the dashed sketch and labeled with its capacity and how different it is, from #1 at 18 oz and 2.0% different to #7 at 19 oz and 2.4%.',
    text: "When a sketch can't be made, the tool lists the 20 closest designs that can, nearest first, with how different each one is from the sketch."},
  {image: 'using', title: 'Use this design', takes: [['update', 'in'], ['look', 'part']],
    alt: 'The sketch replaced by the closest buildable design, with the original sketch dashed over it, flagged: Can be made.',
    text: "The closest one keeps the waist and opens the narrow mouth up to 40 mm, which fits a lid that already exists. Using it swaps it in for the sketch."},
  {image: 'space', title: 'Design space and cost', takes: [['estimate', 'part'], ['cost', 'part']],
    alt: 'A 3D map of 6,314 designs colored by whether they can be made, marking the sketch, the closest buildable designs and bottles on sale today, with an estimated cost per unit of $8.00 to $8.93.',
    text: "Every design also sits on a map of 6,314 generated double-wall designs. The white dots are bottles on sale today. The closest ones set an estimated cost per unit, scaled to this design's steel and forming: $8.00 to $8.93."},
  {image: 'qa-fail', video: 'qa-heat', title: 'QA review', takes: [['check', 'part'], ['look', 'part']],
    alt: 'The heat test running on the bottle and failing: the neck reaches 58 °C against a 48 °C limit. The bottle is cut away to show where the vacuum stops, the vacuum is moved 5 mm up, the test passes at 47 °C and the change is saved.',
    text: "Then the design goes through potential brand QA tests: drop, heat, leak and lid torque."},
  {image: 'qa-fail', video: 'qa-heat', title: 'Fixing what the test found', takes: [['check', 'part'], ['look', 'part']],
    alt: '',
    text: "When a test fails, the tool agentically proposes potential solutions that try to keep the design intent."},
  {image: 'review', title: 'Team review', takes: [['pick', 'in'], ['select', 'in'], ['cost', 'part']],
    alt: 'Team review for Spring 2029 · Japan: three concepts side by side, concept 1 marked team pick with QA passed and changed in QA.',
    text: "Teams can vote and leave comments on which design they prefer."},
  {image: 'techpack', title: 'Tech pack', takes: [['quote', 'in']],
    alt: 'The tech pack for concept 1: a dimensioned drawing, specs with QA passed and one change, three files, and Send for quote.',
    text: "The design the team picks goes out as a tech pack: a drawing with dimensions, the specs and the 3D file. It can be sent for a quote from here or downloaded."},
  {image: 'factory', title: 'Factory', takes: [['estimate', 'part'], ['cost', 'part']],
    alt: 'The Factory page: concept 1 with its quote in and a button to approve it, and two example rows further along, at tooling and T1.',
    text: "Managing communication with the factory."},
];

/** A clip in the screen stack: plays while its step is in view, from the start; with reduced motion it waits, with controls. */
function ScreenVideo({src, poster, on, label}: {src?: string; poster?: string; on: boolean; label: string}) {
  const ref = useRef<HTMLVideoElement>(null);
  const still = useMedia(STILL);
  useEffect(() => {
    const v = ref.current;
    if (!v || !src) return;
    if (on && !still) { v.currentTime = 0; v.play().catch(() => {}); } else v.pause();
  }, [on, src, still]);
  return <video ref={ref} className={on ? 'on' : undefined} src={src} poster={poster} muted loop playsInline preload="metadata"
    controls={on && still} aria-label={on ? label : undefined} aria-hidden={on ? undefined : true} />;
}

function ToolPart() {
  const [active, ref] = useActiveStep();
  const [seen, setSeen] = useState(1);
  useEffect(() => setSeen(n => Math.max(n, active + 2)), [active]);
  const sc = SCREENS[active];
  const ids = new Set(sc.takes.map(([id]) => id)), partial = new Set(sc.takes.filter(([, c]) => c === 'part').map(([id]) => id));
  // each still or clip once, in order; steps that share a clip share one element, so it keeps playing between them
  const keyOf = (s: Screen) => s.video ?? s.image;
  const keys = [...new Set(SCREENS.map(keyOf))];
  const first = (k: string) => SCREENS.findIndex(s => keyOf(s) === k);
  const label = SCREENS[first(keyOf(sc))].alt;
  return (
    <section className="ob-scrolly ob-tool" aria-label="The tool, screen by screen">
      <div className="ob-stage">
        <Timeline mode="dots" active={ids} partial={partial} rest="grey"
          label={'Steps this screen takes on: ' + sc.takes.map(([id]) => ROLE[BY_ID[id].role].name + ', ' + BY_ID[id].text).join(' ')} />
        <figure className="ob-screen">
          <div className="ob-screen-frame">
            {keys.map(k => {
              const s = SCREENS[first(k)], on = k === keyOf(sc), load = first(k) < seen;
              return s.video
                ? <ScreenVideo key={k} on={on} label={label} src={load ? media(s.video + '.mp4') : undefined} poster={load ? media(s.image + '.webp') : undefined} />
                : <img key={k} className={[on && 'on', s.contain && 'ob-contain'].filter(Boolean).join(' ') || undefined} src={load ? media(s.image + '.webp') : undefined} alt={on ? label : ''}
                    aria-hidden={on ? undefined : true} decoding="async" />;
            })}
          </div>
        </figure>
      </div>
      <div className="ob-steps">
        {SCREENS.map((s, i) => (
          <div key={i} ref={ref(i)} data-i={i} className={'ob-step' + (i === active ? ' on' : '')}>
            <div className="ob-card">
              <h3>{s.title}</h3>
              <p className="ob-text">{s.text}</p>
              {s.note && <p className="ob-note">{s.note}</p>}
              <ul className="ob-takes" aria-label="Steps it takes on">
                {s.takes.map(([id, c]) => {
                  const st = BY_ID[id];
                  return (
                    <li key={id} className={'ob-take-' + c}>
                      <i style={{background: ROLE[st.role].fill}} />
                      <span><b>{st.label ?? ROLE[st.role].name}</b> {st.text}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The post: the process today, the tool screen by screen, and what it keeps. */
export default function Story({back, date}: {back: ReactNode; date: string}) {
  return (
    <article className="ob">
      <header className="ob-col ob-head">
        {back}
        <h1>{meta.title}</h1>
        <p className="pb-date">{date}</p>
      </header>
      <div className="ob-col ob-prose">
        <p>This project started with a conversation with a friend and engineer who has worked in water bottle manufacturing for a handful of years. Going in, we wanted to better understand how a product moves from a sketch to a mass-manufactured design today.</p>
        <p>We were interested in manufacturing because we've recently spoken to researchers building out digital capabilities in 3D design. Suddenly we can turn a sketch into a 3D file, and then into a simulation of durability and leak-ability.</p>
        <p>But these tools are not in use yet. The process today still involves dozens of tools and possibly hundreds of back-and-forth communications. Each step happens in a different tool: sketches, CAD, physical quality tests, team review meetings, emails and slides, and quotes in a spreadsheet at the factory. It often takes over a year to go from a sketch to a manufactured sample. Teams are planning today for water bottles that will be on shelves in 2029.</p>
        <h2>The process today</h2>
      </div>

      <TodayPart />

      <div className="ob-col ob-prose">
        <h2>What it could be</h2>
        <p>We were curious what this workflow will become as digital capabilities accelerate, but also what parts of the process should be amplified.</p>
        <p>As coding agents have increasingly been adopted in recent years, design and design iterations are often skipped past. As a result, we end up with a lot of websites that look almost identical: individually interesting, but generic slop en masse. If we automate physical design the same way, we'll get water bottles that are easy to manufacture yet even more of a monoculture than they are today. How can we simplify rigid criteria while allowing the more intangible, hard-to-quantify parts of the process to flourish?</p>
        <p>This project came out of the question of what a single piece of software could look like, but also whether we could give designers a more creative beginning to their process: letting them explore organically within a clearly defined, constrained space of what is manufacturable and passes quality checks.</p>
      </div>

      <ToolPart />

      <div className="ob-col ob-prose">
        <h2>Tacit knowledge</h2>
        <p>In this new process and tool, every design keeps its own history, from the initial trend concepts and sketching through to each change made to it and why.</p>
      </div>
      <figure className="ob-figure">
        <img src={media('review-sheet.webp')} alt="The review sheet for concept 1: the bottle in 3D, its team votes, can be made, QA passed, changed in QA with the vacuum carried 5 mm into the neck, an estimated cost per unit of $8.00 to $8.93 and its tooling needs." loading="lazy" />
        <figcaption>The review sheet for concept 1 still shows the change QA made: the vacuum carried 5 mm into the neck.</figcaption>
      </figure>
      <div className="ob-col ob-prose">
        <p>A lot of what makes the current process work isn't written down anywhere. Things like which shapes a factory can spin, or why a lid got remolded last season, mostly live in markup files and people's heads.</p>
        <p>This type of knowledge usually ends up scattered across tools or in one person's head. Though it wasn't initially an area we were exploring, we found that collecting manufacturing and quality checks in a single platform ended up keeping some of this tacit knowledge with the design itself, letting anyone on the team understand why a bottle design ended up the way it did.</p>
        <p>We're now wondering how far a tool like this could go. With modern physics simulation, how much work could be done on a design up front, before anything gets sampled? Could a system handle the communication with the factory? And could each person on the team have their own system that learns their process, building a clear picture of how the work actually gets done? That would make it much faster to bring new team members and new technologies on board.</p>
        <p><a className="ob-go" href="../bottles/">Open Re-Forming <span aria-hidden="true">↗</span></a></p>
      </div>
    </article>
  );
}
