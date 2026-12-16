/** Shared helpers for the API tests. */
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export interface Answer {
  status: number;
  json: Json;
  text: string;
  headers: { get(name: string): string | null };
}

/** Calls the API with node:http. (Global fetch would go through the
 *  crawler's proxy once a crawl has set it as the process dispatcher.) */
export async function callApi(
  baseUrl: string,
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...opts.headers,
  };
  for (const [k, v] of Object.entries(headers)) if (v === '') delete headers[k];
  return await new Promise((resolve, reject) => {
    const req = request(baseUrl + path, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: Json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* CSV and empty bodies */
        }
        const h = res.headers;
        resolve({
          status: res.statusCode ?? 0,
          json,
          text,
          headers: {
            get: (name) => {
              const v = h[name.toLowerCase()];
              return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v;
            },
          },
        });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
