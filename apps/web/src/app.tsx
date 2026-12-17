import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.js';
import { LogsView } from './ui/LogsView.js';
import { VisualizationView } from './ui/VisualizationView.js';
import { LogAnalyzerView } from './ui/LogAnalyzerView.js';
import { MenuBar } from './platform/MenuBar.js';
import './ui/styles.css';
import './platform/web.css';
import './ui/i18n/index.js';
import './ui/theme.js';

// Same query flags the desktop popup windows use.
const search = window.location.search;
const popup = /[?&]logs=1\b/.test(search) ? (
  <LogsView />
) : /[?&]visualization=1\b/.test(search) ? (
  <VisualizationView />
) : /[?&]loganalyzer=1\b/.test(search) ? (
  <LogAnalyzerView />
) : null;

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {popup ?? (
      <div className="web-shell">
        <MenuBar />
        <div className="web-app">
          <App />
        </div>
      </div>
    )}
  </React.StrictMode>,
);
