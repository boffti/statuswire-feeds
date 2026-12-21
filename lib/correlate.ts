// Services naming the same upstream provider in their own incident text, for alert messages. Ported from the
// dashboard's lib/correlate.ts (HIG-379). It says only what the vendors wrote and when: never that one caused the other.

// Upstream providers, found by name in what a vendor wrote about its incident (title and updates). Nothing else is read.
const NAMES: [string, RegExp][] = [
  ["AWS", /\b(aws|amazon web services|amazon (s3|ec2|sqs|rds|cloudfront|dynamodb))\b/i],
  ["Cloudflare", /\bcloudflare\b/i],
  ["Azure", /\bazure\b/i],
  ["Google Cloud", /\b(google cloud|gcp)\b/i],
  ["Fastly", /\bfastly\b/i],
  ["Akamai", /\bakamai\b/i],
  ["Okta", /\bokta\b/i],
];
// AWS writes its regions like "us-east-1". Other clouds write theirs differently ("us-east1", "East US").
const AWS_REGION = /\b(us|eu|ap|sa|ca|me|af|il|mx)-(east|west|north|south|central|northeast|southeast|northwest|southwest)-\d\b/gi;

// Every upstream a piece of text names. An AWS region also counts as naming AWS.
export function upstreams(text: string): string[] {
  const out = new Set(NAMES.filter(([, re]) => re.test(text)).map(([name]) => name));
  for (const [r] of text.matchAll(AWS_REGION)) out.add("AWS").add(`AWS ${r.toLowerCase()}`);
  return [...out];
}

export const WINDOW_MS = 60 * 60_000; // how close together the incidents must start, as on the wall

export type Incident = { vendor: string; name: string; text: string; start: number };
export type Related = { vendor: string; name: string; provider: string };

// The other vendors whose open incident names a provider this incident's text also names, and started within
// WINDOW_MS of it. One entry per vendor, with the most exact shared name ("AWS us-east-1" over "AWS").
export function related(self: Omit<Incident, "name">, others: Incident[]): Related[] {
  const mine = new Set(upstreams(self.text));
  if (!mine.size) return [];
  const out = new Map<string, Related>();
  for (const o of others) {
    if (o.vendor === self.vendor || Math.abs(o.start - self.start) > WINDOW_MS) continue;
    const shared = upstreams(o.text).filter((u) => mine.has(u)).sort((a, b) => b.length - a.length)[0];
    const had = out.get(o.vendor);
    if (shared && (!had || shared.length > had.provider.length)) out.set(o.vendor, { vendor: o.vendor, name: o.name, provider: shared });
  }
  return [...out.values()];
}

// The message's line: what each vendor wrote, nothing about cause.
export const relatedLine = (list: Related[]) => list.map((r) => `${r.name}'s open incident also names ${r.provider}.`).join(" ");
