import { isIPv6 } from 'node:net';

/**
 * The form of `request.ip` that per-address sign-in limits count. It reads no header: `request.ip` is still resolved by
 * Express from `TRUST_PROXY_HOPS`.
 *
 * One IPv6 subscriber usually holds a whole /64 and can use a new address for every request, so IPv6 is counted per /64.
 * An IPv4-mapped address (`::ffff:a.b.c.d`) is the same client as `a.b.c.d`. IPv4 addresses are returned unchanged.
 */
export function clientAddress(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const bare = ip.split('%')[0]!;
  if (!isIPv6(bare)) return ip;
  // The URL parser gives one canonical spelling: lower case, no leading zeros, an embedded IPv4 written as hex.
  const [head = '', tail = ''] = new URL(`http://[${bare}]`).hostname.slice(1, -1).split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    return groups
      .slice(6)
      .flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 0xff])
      .join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}
