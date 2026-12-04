import { isIP } from 'node:net';

/**
 * Express "trust proxy" setting: false (no proxy, use the socket address), the number of
 * reverse proxies in front of the app, or the addresses/subnets of those proxies.
 */
export type TrustProxySetting = false | number | string[];

const MAX_PROXY_HOPS = 10;
const PROXY_ADDRESS_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isProxyAddress(entry: string): boolean {
  if (PROXY_ADDRESS_KEYWORDS.has(entry)) return true;
  const [address, prefix, ...rest] = entry.split('/');
  const version = isIP(address ?? '');
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

/**
 * Parses TRUST_PROXY. `true` is refused on purpose: it makes Express take the left-most
 * X-Forwarded-For entry, which any client can set, so per-IP rate limits could be bypassed.
 */
export function parseTrustProxy(value: unknown): TrustProxySetting {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (raw === '' || raw === 'false' || raw === '0') return false;
  if (raw === 'true') {
    throw new Error(
      'TRUST_PROXY=true would trust client-supplied X-Forwarded-For headers. Use the number of proxies in front of the API (e.g. 1) or their addresses (e.g. loopback).',
    );
  }
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops > MAX_PROXY_HOPS) {
      throw new Error(`TRUST_PROXY must be between 0 and ${MAX_PROXY_HOPS} proxy hops.`);
    }
    return hops;
  }
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const invalid = entries.find((entry) => !isProxyAddress(entry));
  if (entries.length === 0 || invalid !== undefined) {
    throw new Error(
      'TRUST_PROXY must be false, a proxy hop count, or a comma-separated list of loopback, linklocal, uniquelocal, IP addresses or CIDR ranges.',
    );
  }
  return entries;
}
