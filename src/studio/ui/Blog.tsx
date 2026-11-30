import {lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type MouseEvent, type ReactNode} from 'react';
import {longDate, parsePost, type Post} from '../blog/markdown';
import {StudioNav} from './Nav';

// Every Markdown file in src/studio/blog/posts/ is a post; its file name (without .md) is its address (?p=name).
const FILES = import.meta.glob('/src/studio/blog/posts/*.md', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;
// A post's images and videos sit in a folder named after it and are written ./<name>/<file>; the build bundles them.
const MEDIA = import.meta.glob('/src/studio/blog/posts/*/*.{png,jpg,jpeg,webp,gif,svg,mp4,webm}', {query: '?url', import: 'default', eager: true}) as Record<string, string>;
const media = (url: string) => MEDIA[`/src/studio/blog/posts/${url.replace(/^\.\//, '')}`] ?? url;

// A story is a post that needs more than Markdown (a scrolling one, say): a folder in src/studio/blog/stories/ whose
// name is its address, with meta.ts (title, date, summary, thumbnail) and Story.tsx, loaded only when it is opened.
interface StoryMeta {title: string; date: string; summary: string; author?: string; thumbnail?: string}
type StoryView = ComponentType<{back: ReactNode; date: string}>;
const STORY_META = import.meta.glob('/src/studio/blog/stories/*/meta.ts', {import: 'meta', eager: true}) as Record<string, StoryMeta>;
const STORY_VIEWS = import.meta.glob('/src/studio/blog/stories/*/Story.tsx') as Record<string, () => Promise<{default: StoryView}>>;
type Entry = Post & {View?: StoryView};
const STORIES: Entry[] = Object.entries(STORY_META).map(([path, meta]) => {
  const dir = path.slice(0, -'/meta.ts'.length);
  return {...meta, slug: dir.split('/').pop()!, html: '', View: lazy(STORY_VIEWS[dir + '/Story.tsx'])};
});

const POSTS: Entry[] = [
  ...Object.entries(FILES).map(([path, raw]) => parsePost(path.split('/').pop()!.replace(/\.md$/, ''), raw, media)),
  ...STORIES,
].sort((a, b) => b.date.localeCompare(a.date));

const current = () => new URLSearchParams(location.search).get('p');

/** The blog: newest posts first; one post at ?p=its-file-name. */
export function Blog() {
  const [slug, setSlug] = useState(current);
  useEffect(() => { const back = () => setSlug(current()); addEventListener('popstate', back); return () => removeEventListener('popstate', back); }, []);
  const post = useMemo(() => POSTS.find(p => p.slug === slug) ?? null, [slug]);
  useEffect(() => { document.title = post ? `${post.title} · Probable Pieces` : 'Blog · Probable Pieces'; scrollTo(0, 0); }, [post]);
  const open = (s: string | null) => (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    history.pushState(null, '', s ? `?p=${encodeURIComponent(s)}` : './');
    setSlug(s);
  };

  return (
    <>
      <StudioNav current="blog" />
      <main className="st pb">
        {post?.View ? (
          <Suspense fallback={<p className="pb-empty">Loading</p>}>
            <post.View back={<a className="pb-back" href="./" onClick={open(null)}>Blog</a>} date={longDate(post.date)} />
          </Suspense>
        ) : post ? (
          <article className="pb-post">
            <a className="pb-back" href="./" onClick={open(null)}>Blog</a>
            <h1>{post.title}</h1>
            <p className="pb-date">{longDate(post.date)}{post.author ? ` · ${post.author}` : ''}</p>
            {post.cover && <img className="pb-cover" src={post.cover} alt="" />}
            <div className="pb-body" dangerouslySetInnerHTML={{__html: post.html}} />
          </article>
        ) : (
          <>
            <h1 className="pb-head">Blog</h1>
            {slug && <p className="pb-empty">That post is not here.</p>}
            {POSTS.length ? (
              <ul className="pb-list">
                {POSTS.map(p => (
                  <li key={p.slug}>
                    <a href={`?p=${encodeURIComponent(p.slug)}`} onClick={open(p.slug)}>
                      <div className={`pb-card-body${p.slug === 'one-bottle-two-briefs' ? ' pb-card-bottle' : ''}`}>
                        <div className="pb-card-copy">
                          <h2>{p.title}</h2>
                          {p.summary && <p className="pb-summary">{p.summary}</p>}
                        </div>
                        {(p.thumbnail || p.cover) && <img src={p.thumbnail || p.cover} alt="" loading="lazy" />}
                      </div>
                      <div className="pb-card-footer">
                        {p.date && <time className="pb-date" dateTime={p.date}>{longDate(p.date)}</time>}
                      </div>
                    </a>
                  </li>
                ))}
              </ul>
            ) : <p className="pb-empty">No posts yet.</p>}
          </>
        )}
      </main>
    </>
  );
}
