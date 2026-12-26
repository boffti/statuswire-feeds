// The rate-limit key for /mcp: an IPv4 address as it is, an IPv6 address by its /64. One IPv6 network is usually
// handed a whole /64, so keying on the full address would let one caller rotate through 2^64 keys. The key goes to
// the rate-limit binding, and is not logged. Only src/alerts.ts stores anything from it: 16 bits of an HMAC. `bits` widens the IPv6 block: the cap on alert
// subscriptions per network (src/alerts.ts) keys by /48, since a /48 is 65,536 /64s and a host hands out /48s cheaply.
export function limitKey(ip: string | null, bits: 48 | 64 = 64): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const addr = ip.split("%")[0].toLowerCase(); // a zone id ("fe80::1%eth0") is not part of the address
  const groups = expand(addr);
  if (!groups) return addr;
  // Only an IPv4-mapped address (::ffff:a.b.c.d, or the same written in hex) is an IPv4 caller, keyed as that address.
  // Any other address, one with a dotted tail included (64:ff9b::192.0.2.1), is keyed by its /64.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  return `${groups.slice(0, bits / 16).map((g) => g.toString(16)).join(":")}::/${bits}`;
}

// The addresses that Anthropic calls connectors from, for everybody who uses one in claude.ai: 160.79.104.0/21 and
// 153.61.216.0/21 (platform.claude.com/docs/en/api/ip-addresses, "Connectors", read 2026-12-26).
const CLAUDE = [[160, 79, 104], [153, 61, 216]] as const;
export function fromClaude(ip: string | null): boolean {
  const b = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip ?? "")?.slice(1).map(Number);
  return !!b && CLAUDE.some(([x, y, z]) => b[0] === x && b[1] === y && b[2] >= z && b[2] < z + 8);
}

// An IPv6 address as its eight 16-bit groups, or undefined when it is not one. A dotted IPv4 tail is two groups.
function expand(addr: string): number[] | undefined {
  let text = addr;
  const v4 = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    const b = v4.slice(2).map(Number);
    if (b.some((n) => n > 255)) return undefined;
    text = `${v4[1]}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 2 && fill === 0)) return undefined;
  const all = [...head, ...Array.from({ length: fill }, () => "0"), ...tail];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return all.map((g) => parseInt(g, 16));
}
