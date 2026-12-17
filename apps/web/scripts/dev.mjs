// `npm run web`: builds the packages, then starts the API server and the
// web app together. Stopping either one stops both.
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
for (const ws of ['packages/shared-types', 'packages/db', 'packages/core', 'apps/api-server']) {
  execSync(`npm run build --workspace ${ws}`, { cwd: root, stdio: 'inherit' });
}

const env = {
  ...process.env,
  FREECRAWL_API_LOCAL_MODE: 'true',
  // A new key each run; only the server and the Vite proxy see it.
  FREECRAWL_API_KEY: randomBytes(32).toString('hex'),
  FREECRAWL_API_KEYS: undefined,
  FREECRAWL_API_DATA_DIR: process.env.FREECRAWL_API_DATA_DIR ?? join(homedir(), '.freecrawl-web'),
};

const children = [
  spawn(process.execPath, [join(root, 'apps/api-server/dist/index.js')], { env, stdio: 'inherit' }),
  spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js')], {
    cwd: join(root, 'apps/web'),
    env,
    stdio: 'inherit',
  }),
];
for (const child of children) {
  child.on('exit', (code) => {
    for (const other of children) other.kill();
    process.exitCode ||= code ?? 0;
  });
}
