import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { apiProxy } from './vite-api-proxy.js';

export default defineConfig({
  plugins: [react(), apiProxy()],
});
