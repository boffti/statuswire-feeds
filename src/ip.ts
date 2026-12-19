// The rate-limit key for /mcp: an IPv4 address as it is, an IPv6 address by its /64. One IPv6 network is usually
// handed a whole /64, so keying on the full address would let one caller rotate through 2^64 keys. The key goes to
// the rate-limit binding only; it is not stored or logged by this code.
export function limitKey(ip: string | null): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const addr = ip.split("%")[0].toLowerCase(); // a zone id ("fe80::1%eth0") is not part of the address
  // An IPv4 address written as IPv6 (::ffff:192.0.2.1) is keyed as the IPv4 address it carries.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr)?.[1];
  if (v4) return v4;
  const halves = addr.split("::");
  if (halves.length > 2) return addr;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array.from({ length: fill }, () => "0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return addr;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
