// Tests the public address the way the internet reaches it. This PC's own DNS answers
// with a private Tailscale address, which works even when nobody outside can get in.
import { Resolver } from 'node:dns/promises';
import https from 'node:https';

const DNS_SERVERS = ['1.1.1.1', '8.8.8.8'];
const NO_SUCH_NAME = ['ENOTFOUND', 'ENODATA'];

function isPrivateTailscale(ip) {
  const [first, second] = ip.split('.').map(Number);
  return first === 100 && second >= 64 && second < 128;
}

export function publicAddresses(host) {
  const resolver = new Resolver({ timeout: 5000, tries: 2 });
  resolver.setServers(DNS_SERVERS);
  return resolver.resolve4(host);
}

/** One request through one public server; resolves with the HTTP status. */
export function reachThrough(ip, host, token, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: ip,
      port: 443,
      servername: host,
      path: '/health',
      headers: { host, 'x-pcremote-check': token },
      agent: false,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end();
  });
}

/**
 * Returns check(publicUrl, token): 'ok' if this app answered, 'down' if it did not,
 * 'unknown' if it could not be tested (for example while the internet is down).
 */
export function createPublicCheck({ resolve = publicAddresses, reach = reachThrough } = {}) {
  return async (publicUrl, token) => {
    const host = new URL(publicUrl).hostname;
    let addresses;
    try {
      addresses = await resolve(host);
    } catch (error) {
      return NO_SUCH_NAME.includes(error.code) ? 'down' : 'unknown';
    }
    const outside = addresses.filter((ip) => !isPrivateTailscale(ip));
    if (!outside.length) return 'unknown';
    const answers = await Promise.all(outside.map((ip) => reach(ip, host, token).catch(() => null)));
    return answers.includes(204) ? 'ok' : 'down';
  };
}
