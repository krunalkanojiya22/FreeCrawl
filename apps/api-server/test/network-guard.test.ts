/**
 * Unit tests for the network guard: which addresses count as internal,
 * how the allowlist works, and that the proxy refuses or allows a tunnel.
 * Everything here talks to 127.0.0.1 only.
 */
import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BlockedAddressError,
  HostPolicy,
  isBlockedAddress,
  startGuardProxy,
  type GuardProxy,
} from '../src/network-guard.js';
import { listen } from './helpers.js';

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '::ffff:169.254.169.254',
    '64:ff9b::a00:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2002:7f00:1::',
    'not-an-ip',
  ])('blocks %s', (addr) => {
    expect(isBlockedAddress(addr)).toBe(true);
  });

  it.each(['1.1.1.1', '8.8.8.8', '93.184.215.14', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001::1'])(
    'allows %s',
    (addr) => {
      expect(isBlockedAddress(addr)).toBe(false);
    },
  );
});

describe('HostPolicy', () => {
  it('refuses literal private addresses and localhost', async () => {
    const policy = new HostPolicy();
    await expect(policy.resolve('127.0.0.1', 80)).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(policy.resolve('[::1]', 80)).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(policy.resolve('localhost', 80)).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('lets an allowlisted host through, on any port or only the one named', async () => {
    const anyPort = new HostPolicy(['localhost']);
    expect(await anyPort.resolve('localhost', 8080)).toMatchObject({ address: expect.any(String) });
    const onePort = new HostPolicy(['127.0.0.1:8080']);
    expect(await onePort.resolve('127.0.0.1', 8080)).toEqual({ address: '127.0.0.1', family: 4 });
    await expect(onePort.resolve('127.0.0.1', 8081)).rejects.toBeInstanceOf(BlockedAddressError);
  });
});

/** Sends a raw CONNECT through the proxy and returns its status line. */
function connectThrough(proxyUrl: string, target: string): Promise<string> {
  const { hostname, port } = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), hostname, () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    socket.once('data', (d: Buffer) => {
      resolve(d.toString('latin1').split('\r\n')[0] ?? '');
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

describe('the guard proxy', () => {
  let allowed: Server;
  let allowedHost: string;
  let secret: Server;
  let secretHost: string;
  let guard: GuardProxy;
  const blocked: string[] = [];

  beforeAll(async () => {
    allowed = createServer((_req, res) => res.end('ok'));
    allowedHost = new URL(await listen(allowed)).host;
    secret = createServer((_req, res) => res.end('secret'));
    secretHost = new URL(await listen(secret)).host;
    guard = await startGuardProxy(new HostPolicy([allowedHost]), (target) => blocked.push(target));
  });

  afterAll(async () => {
    await guard?.close();
    await new Promise((r) => allowed?.close(r));
    await new Promise((r) => secret?.close(r));
  });

  it('opens a tunnel to an allowed host', async () => {
    expect(await connectThrough(guard.url, allowedHost)).toMatch(/^HTTP\/1\.1 200/);
  });

  it('refuses a tunnel to an internal address, by IP or by name', async () => {
    const port = new URL(`http://${secretHost}`).port;
    expect(await connectThrough(guard.url, secretHost)).toMatch(/^HTTP\/1\.1 403/);
    expect(await connectThrough(guard.url, `localhost:${port}`)).toMatch(/^HTTP\/1\.1 403/);
    expect(await connectThrough(guard.url, '169.254.169.254:80')).toMatch(/^HTTP\/1\.1 403/);
    expect(guard.blockedCount).toBe(3);
    expect(blocked).toContain(secretHost);
  });

  it('refuses a plain proxied request to an internal address', async () => {
    const { hostname, port } = new URL(guard.url);
    const status = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), hostname, () => {
        socket.write(`GET http://${secretHost}/ HTTP/1.1\r\nHost: ${secretHost}\r\nConnection: close\r\n\r\n`);
      });
      socket.once('data', (d: Buffer) => {
        resolve(d.toString('latin1').split('\r\n')[0] ?? '');
        socket.destroy();
      });
      socket.on('error', reject);
    });
    expect(status).toMatch(/^HTTP\/1\.1 403/);
  });
});
