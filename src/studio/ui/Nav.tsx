import {Mark} from './Shapes';

/** The mark home, and the other pages. Links are relative so they work at the site root and under /studio/. */
export function StudioNav({current}: {current: 'pieces' | 'atlas' | 'forms' | 'blog'}) {
  const home = '../';
  const pages = [
    {id: 'home', label: 'Home', href: home},
    {id: 'blog', label: 'Blog', href: `${home}blog/`},
    {id: 'atlas', label: 'Projects', href: `${home}atlas/`},
  ] as const;
  if (current === 'pieces') {
    return (
      <nav className="st-nav pp-landing-nav" aria-label="Probable Pieces">
        <a className="st-home" href={home} aria-label="Probable Pieces home"><Mark /></a>
        <div className="st-links">
          <a href="../atlas/">Pieces Atlas</a>
          <a className="pp-stools-link" href="../stools2/">Stools v2</a>
        </div>
      </nav>
    );
  }
  // the blog keeps only the way home
  const links = current === 'blog' ? pages.filter(p => p.id === 'home') : pages;
  return (
    <nav className="st-nav" aria-label="Probable Pieces">
      <a className="st-home" href={home} aria-label="Probable Pieces home"><Mark /></a>
      {current !== 'atlas' && (
        <span className={'st-links' + (links.length === 1 ? ' st-links-one' : '')}>
          {links.map(p => <a key={p.id} href={p.href} aria-current={p.id === current ? 'page' : undefined}>{p.label}</a>)}
        </span>
      )}
    </nav>
  );
}
