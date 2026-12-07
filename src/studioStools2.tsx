import React from 'react';
import {createRoot} from 'react-dom/client';
import {Stools2App} from './studio/stools2/App';
import './studio.css';
import './stools.css';
import './stools2.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><Stools2App /></React.StrictMode>);
