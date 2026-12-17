// The bridge must be installed before any UI module runs: the store and i18n
// read `window.freecrawl` at import time, so the UI is imported afterwards.
import { bridge } from './platform/bridge.js';

window.freecrawl = bridge;
void import('./app.js');
