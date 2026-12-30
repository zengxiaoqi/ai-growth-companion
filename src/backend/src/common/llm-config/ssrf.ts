import { isIP } from 'net';
import { promises as dns } from 'dns';

export interface DnsAddress {
  address: string;
  family: number;
}

export type DnsLookup = (hostname: string) => Promise<DnsAddress[]>;

const defaultLookup: DnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true }) as Promise<DnsAddress[]>;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'metadata.azure.com',
]);

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isBlockedIPv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT (incl. 100.100.100.200)
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function parseIPv6(ip: string): number[] | null {
  // Strip zone index (fe80::1%eth0)
  const base = ip.split('%')[0];
  const doubleColon = base.indexOf('::');
  let head: string[];
  let tail: string[];
  if (doubleColon >= 0) {
    const left = base.slice(0, doubleColon);
    const right = base.slice(doubleColon + 2);
    head = left ? left.split(':') : [];
    tail = right ? right.split(':') : [];
  } else {
    head = base.split(':');
    tail = [];
  }

  const expand = (segments: string[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg) return [];
      if (seg.includes('.')) {
        // Embedded IPv4 occupies the final two groups.
        const v4 = parseIPv4(seg);
        if (!v4) return [];
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) return [];
        out.push(parseInt(seg, 16));
      }
    }
    return out;
  };

  const headBytes = expand(head);
  const tailBytes = expand(tail);
  if (doubleColon >= 0) {
    const missing = 8 - headBytes.length - tailBytes.length;
    if (missing < 0) return null;
    return [...headBytes, ...new Array(missing).fill(0), ...tailBytes];
  }
  const all = expand(base.split(':'));
  return all.length === 8 ? all : null;
}

function isBlockedIPv6(ip: string): boolean {
  const bytes = parseIPv6(ip);
  if (!bytes) return true; // fail closed on unparseable values

  const allZero = bytes.every((b) => b === 0);
  if (allZero) return true; // ::
  const loopback = bytes.slice(0, 7).every((b) => b === 0) && bytes[7] === 1;
  if (loopback) return true; // ::1

  // bytes are eight 16-bit groups.
  const embeddedV4 = [bytes[6] >> 8, bytes[6] & 0xff, bytes[7] >> 8, bytes[7] & 0xff];
  // IPv4-mapped ::ffff:a.b.c.d
  if (bytes.slice(0, 5).every((b) => b === 0) && bytes[5] === 0xffff) {
    return isBlockedIPv4(embeddedV4);
  }
  // NAT64 64:ff9b::/96
  if (bytes[0] === 0x0064 && bytes[1] === 0xff9b && bytes.slice(2, 6).every((b) => b === 0)) {
    return isBlockedIPv4(embeddedV4);
  }

  if ((bytes[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((bytes[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((bytes[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const octets = parseIPv4(ip);
    return !octets || isBlockedIPv4(octets);
  }
  if (version === 6) return isBlockedIPv6(ip);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true;
  if (host.endsWith('.internal')) return true;
  if (host.endsWith('.home.arpa')) return true;
  if (/[\s/\\]/.test(host)) return true;
  return false;
}

/**
 * Validate and normalize a user-supplied OpenAI-compatible base URL.
 *
 * Rules:
 * - must be HTTPS (no http, file, etc.)
 * - no embedded credentials, query or hash
 * - hostname must not be localhost / internal names
 * - literal IP or every resolved DNS address must be public
 *
 * The resolver is injectable so unit tests never touch the network.
 */
export async function validateExternalHttpsUrl(
  raw: string,
  lookup: DnsLookup = defaultLookup,
): Promise<string> {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('接口地址不能为空');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('接口地址格式无效');
  }
  if (url.protocol !== 'https:') {
    throw new Error('接口地址必须使用 https://');
  }
  if (url.username || url.password) {
    throw new Error('接口地址不能包含账号密码');
  }
  if (url.search || url.hash) {
    throw new Error('接口地址不能包含查询参数或锚点');
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (isBlockedHostname(hostname)) {
    throw new Error('接口地址不能指向本机或内网主机');
  }

  if (isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error('接口地址不能指向本机、内网或云元数据地址');
    }
  } else {
    let addresses: DnsAddress[];
    try {
      addresses = await lookup(hostname);
    } catch {
      throw new Error('无法解析接口地址的主机名');
    }
    if (!addresses || addresses.length === 0) {
      throw new Error('无法解析接口地址的主机名');
    }
    if (addresses.some((entry) => isBlockedIpAddress(entry.address))) {
      throw new Error('接口地址解析到本机、内网或云元数据地址');
    }
  }

  return url.toString().replace(/\/+$/, '');
}
