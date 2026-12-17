// Forwards /api/* to the local API server and adds the key, so the key
// never reaches the browser. Requests from other websites are refused.
import type { Connect, Plugin } from 'vite';

const sameOrigin: Connect.NextHandleFunction = (req, res, next) => {
  const { origin, host } = req.headers;
  const site = req.headers['sec-fetch-site'];
  const foreign =
    (site !== undefined && site !== 'same-origin' && site !== 'none') ||
    (origin !== undefined && origin !== `http://${host}`);
  if (!foreign) return next();
  res.statusCode = 403;
  res.end('Forbidden');
};

export function apiProxy(): Plugin {
  const key = process.env.FREECRAWL_API_KEY;
  const proxy = {
    '/api': {
      target: `http://127.0.0.1:${process.env.FREECRAWL_API_PORT ?? '8787'}`,
      rewrite: (path: string) => path.replace(/^\/api/, ''),
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    },
  };
  return {
    name: 'freecrawl-api-proxy',
    config: () => ({ server: { proxy }, preview: { proxy } }),
    configureServer: (server) => void server.middlewares.use('/api', sameOrigin),
    configurePreviewServer: (server) => void server.middlewares.use('/api', sameOrigin),
  };
}
