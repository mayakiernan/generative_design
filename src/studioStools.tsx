import React from 'react';
import {createRoot} from 'react-dom/client';
import {StoolsApp} from './studio/stools/ui/StoolsApp';
import './studio.css';
import './stools.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><StoolsApp /></React.StrictMode>);
