import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    server: {
      deps: {
        // Load the built workspace packages with Node itself. Vite's
        // transform drops the `node:` prefix of `node:sqlite` (used by
        // @freecrawl/db), which then cannot be found.
        external: [/\/packages\/[^/]+\/dist\//],
      },
    },
  },
});
