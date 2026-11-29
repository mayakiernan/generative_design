import React from 'react';
import {createRoot} from 'react-dom/client';
import {BottleProjects} from './studio/bottles/BottleProjects';
import './slots.css';
import './studio.css';
import './bottles.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><BottleProjects /></React.StrictMode>);
