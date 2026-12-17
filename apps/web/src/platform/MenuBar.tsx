// Stand-in for the Electron application menu (apps/desktop/src/main/menu.ts).
// English only for now; the desktop menu labels are translated in the main process.
import { ServerStatus } from './ServerStatus.js';
import { useState } from 'react';
import type { MenuEvent } from '@freecrawl/shared-types';
import { emitMenu, openView, setTheme } from './bridge.js';

type Item = [label: string, action: MenuEvent | (() => void)];

const MENUS: [string, Item[]][] = [
  [
    'File',
    [
      ['New Project', 'new-project'],
      ['Manage Projects…', 'manage-projects'],
      ['Clear Crawl Data', 'clear-crawl'],
      ['Export As…', 'export-as'],
      ['Compare With Project…', 'compare-with-project'],
      ['Compare With Previous Crawl', 'compare-with-previous'],
      ['Scheduled Crawl…', 'open-scheduled-crawl'],
      ['Save Project', 'save-project'],
      ['Settings…', 'open-settings'],
    ],
  ],
  [
    'View',
    [
      ['Overview Sidebar', 'toggle-sidebar'],
      ['Detail Panel', 'toggle-detail-panel'],
      ['Dark Theme', () => setTheme('dark')],
      ['Light Theme', () => setTheme('light')],
    ],
  ],
  ['Visualization', [['Open Visualization', 'open-visualization']]],
  ['Reports', [['Reports…', 'open-reports']]],
  ['Log Analyzer', [['Open Log Analyzer', () => openView('loganalyzer')]]],
  [
    'Help',
    [
      ['Show Logs', () => openView('logs')],
      ['Robots.txt Tester…', 'open-robots-tester'],
      ['Sitemap Validator…', 'open-sitemap-validator'],
    ],
  ],
];

export function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <nav
      className="relative z-50 flex items-center gap-1 border-b border-surface-800 bg-surface-900 px-2 text-xs"
      onMouseLeave={() => setOpen(null)}
    >
      {MENUS.map(([title, items]) => (
        <div key={title} className="relative">
          <button
            type="button"
            className="px-2 py-1 hover:bg-surface-800"
            aria-expanded={open === title}
            onClick={() => setOpen(open === title ? null : title)}
            onMouseEnter={() => open && setOpen(title)}
          >
            {title}
          </button>
          {open === title && (
            <div className="absolute left-0 top-full min-w-56 border border-surface-700 bg-surface-900 py-1 shadow-xl">
              {items.map(([label, action]) => (
                <button
                  key={label}
                  type="button"
                  className="block w-full px-3 py-1 text-left hover:bg-surface-800"
                  onClick={() => {
                    setOpen(null);
                    if (typeof action === 'string') emitMenu(action);
                    else action();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <span className="ml-auto text-amber-400">Sample data · <ServerStatus /></span>
    </nav>
  );
}
