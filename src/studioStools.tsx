import React from 'react';
import {createRoot} from 'react-dom/client';
import {StoolsPage} from './studio/stools/ui/StoolsPage';
import './studio.css';
import './stools.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><StoolsPage /></React.StrictMode>);
