/**
 * The Stools page: the home page with every stool, or one stool at one of its steps. A run keeps going when you move
 * between them; closing the page while one is going asks first.
 */
import {useEffect} from 'react';
import {StudioNav} from '../../ui/Nav';
import {flush} from '../designs';
import {anyRunning} from '../runs';
import {Editor} from './Editor';
import {Home} from './Home';
import {useRoute} from './nav';

export function StoolsApp() {
  const route = useRoute();
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => { flush(); if (anyRunning()) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', before);
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('beforeunload', before); window.removeEventListener('pagehide', flush); };
  }, []);
  return (
    <div className="st fp">
      <StudioNav current="forms" />
      <main className="fp-main">
        {route.page === 'home' ? <Home /> : <Editor key={route.id} id={route.id} step={route.step} result={route.result} />}
      </main>
    </div>
  );
}
