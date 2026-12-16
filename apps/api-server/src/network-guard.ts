import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { BlockList, connect, isIP, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * Keeps crawls on the public internet.
 *
 * A crawl can be pointed at, or redirected to, an address on the server's
 * own network (127.0.0.1, 10.x, the cloud metadata service at
 * 169.254.169.254, …). Checking the start URL is not enough: a public page
 * can redirect or link anywhere, and a hostname can resolve to a private
 * address. So every connection the crawler makes goes through a small
 * forward proxy (see `startGuardProxy`) that resolves the host itself,
 * refuses private and reserved addresses, and then connects to the exact
 * address it checked, so the answer cannot change between check and use.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata services
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 96], // unspecified, loopback, IPv4-compatible (::a.b.c.d)
  ['64:ff9b::', 96], // NAT64, can reach IPv4 private ranges
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, can embed private IPv4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for loopback, private, link-local and other non-public addresses. */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) {
    // The URL parser writes every spelling of an IPv6 address the same
    // way (0:0:0:0:0:ffff:7f00:1 and ::ffff:127.0.0.1 both become
    // ::ffff:7f00:1), so the checks below cannot be dodged by notation.
    const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    // An IPv4 address written as IPv6 reaches that IPv4 address.
    const mapped = /^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
    if (mapped) {
      const n = parseInt(mapped[1]!, 16) * 65536 + parseInt(mapped[2]!, 16);
      const v4 = [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.');
      return blocked.check(v4, 'ipv4');
    }
    return blocked.check(canonical, 'ipv6');
  }
  // Not an address at all: refuse rather than guess.
  return true;
}

export class BlockedAddressError extends Error {}

/** Which hosts a crawl may reach. */
export class HostPolicy {
  private readonly allowed: Set<string>;

  /**
   * @param allowedHosts exceptions, as `host` (any port) or `host:port`,
   *   for internal sites the operator wants crawlable on purpose.
   */
  constructor(allowedHosts: readonly string[] = []) {
    this.allowed = new Set(allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  }

  isAllowedHost(hostname: string, port: number): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    return this.allowed.has(host) || this.allowed.has(`${host}:${port}`);
  }

  /**
   * Resolves `hostname` and returns the address to connect to. Throws
   * BlockedAddressError when any address it resolves to is not public, so
   * a name with one public and one private record is refused too.
   */
  async resolve(hostname: string, port: number): Promise<{ address: string; family: 4 | 6 }> {
    const host = hostname.replace(/^\[|\]$/g, '');
    const literal = isIP(host);
    const addresses =
      literal !== 0
        ? [{ address: host, family: literal }]
        : await lookup(host, { all: true, verbatim: false });
    if (addresses.length === 0) throw new Error(`${hostname} did not resolve.`);
    if (!this.isAllowedHost(hostname, port)) {
      const bad = addresses.find((a) => isBlockedAddress(a.address));
      if (bad) {
        throw new BlockedAddressError(
          literal !== 0
            ? `${hostname} is a private or reserved address.`
            : `${hostname} resolves to ${bad.address}, which is a private or reserved address.`,
        );
      }
    }
    const first = addresses[0]!;
    return { address: first.address, family: first.family === 6 ? 6 : 4 };
  }
}

export interface GuardProxy {
  /** `http://127.0.0.1:<port>`, for the crawler's `proxyUrl`. */
  url: string;
  /** Requests refused so far, for logs and tests. */
  readonly blockedCount: number;
  close(): Promise<void>;
}

/**
 * A forward proxy on 127.0.0.1 that only lets connections through to
 * public addresses. It handles CONNECT tunnels (what undici's ProxyAgent
 * uses for both http and https) and plain absolute-URL HTTP requests.
 * Each redirect the crawler follows is a new connection, so it is checked
 * too.
 */
export async function startGuardProxy(
  policy: HostPolicy,
  onBlocked: (target: string, reason: string) => void = () => undefined,
): Promise<GuardProxy> {
  let blockedCount = 0;
  const tunnels = new Set<Socket>();
  const refuse = (target: string, reason: string): void => {
    blockedCount++;
    onBlocked(target, reason);
  };

  const server: Server = createServer((req, res) => {
    void forwardPlain(req).then(
      (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      },
      (err: unknown) => {
        const isBlocked = err instanceof BlockedAddressError;
        if (isBlocked) refuse(req.url ?? '', err.message);
        if (!res.headersSent) {
          res.writeHead(isBlocked ? 403 : 502, { 'Content-Type': 'text/plain' });
        }
        res.end(isBlocked ? 'Blocked: private or reserved address.' : 'Bad gateway.');
      },
    );
  });

  async function forwardPlain(req: IncomingMessage): Promise<IncomingMessage> {
    const target = new URL(req.url ?? '');
    if (target.protocol !== 'http:') throw new Error('Only http:// URLs can be proxied directly.');
    const port = Number(target.port) || 80;
    const { address, family } = await policy.resolve(target.hostname, port);
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    return await new Promise((resolve, reject) => {
      const upstream = httpRequest(
        {
          host: address,
          family,
          port,
          method: req.method,
          path: target.pathname + target.search,
          headers,
          setHost: false,
        },
        resolve,
      );
      upstream.on('error', reject);
      req.pipe(upstream);
    });
  }

  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    const target = req.url ?? '';
    const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(target);
    const port = m ? Number(m[2]) : NaN;
    if (!m || !(port > 0 && port < 65536)) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    client.on('error', () => undefined);
    tunnels.add(client);
    client.on('close', () => tunnels.delete(client));
    policy.resolve(m[1]!, port).then(
      ({ address, family }) => {
        let established = false;
        const upstream = connect({ host: address, port, family }, () => {
          established = true;
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length > 0) upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => {
          if (!established && client.writable) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          else client.destroy();
        });
        client.on('close', () => upstream.destroy());
      },
      (err: unknown) => {
        if (err instanceof BlockedAddressError) {
          refuse(target, err.message);
          client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        } else {
          client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        }
      },
    );
  });
  server.on('clientError', (_err, socket) => socket.destroy());

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get blockedCount() {
      return blockedCount;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of tunnels) socket.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
