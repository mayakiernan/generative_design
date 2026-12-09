import React from 'react';
import {createRoot} from 'react-dom/client';
// The Stools Survey: Maya's survey version of Stools v2 (stools-survey, 96cf6ba), kept as its own tool at /survey
// so /stools2 stays as is. Its own stool list (localStorage stools-survey.designs.v1) and contest submissions.
import {Stools2App as SurveyApp} from './studio/survey/App';
import './studio.css';
import './stools.css';
import './survey.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><SurveyApp /></React.StrictMode>);
