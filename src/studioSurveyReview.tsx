import React from 'react';
import {createRoot} from 'react-dom/client';
// The Stools Survey review page at /survey/review/: contest entries with their stools in 3D, their answers and cut
// files. The entries come from /api/stools-survey-submission behind the reviewer login.
import {ReviewApp} from './studio/survey/review/ReviewApp';
import './studio.css';
import './survey.css';
import './surveyReview.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><ReviewApp /></React.StrictMode>);
