// The polite reader shared by pnpm logos and pnpm profiles: an honest user agent, one request at a time per host with a
// pause, robots.txt asked at every hop, and a host that showed a bot challenge (or a 429) asked nothing more this run.
import { MAX_BYTES, robotsAllow } from "../lib/icon.ts";

export const UA = "statuswire/0.1 (+status feed reader)";
export const PAUSE = 1000; // between two requests to the same host
export const PAGE_BYTES = 2 * 1024 * 1024; // ponytail: icon links past the first 2 MB of a home page are not seen

// One request at a time per host, PAUSE apart.
export let requests = 0; // every request sent this run, robots.txt included
const hostFree = new Map<string, Promise<void>>();
async function turn<T>(host: string, job: () => Promise<T>): Promise<T> {
  const before = hostFree.get(host) ?? Promise.resolve();
  let done!: () => void;
  hostFree.set(host, new Promise((r) => (done = r)));
  await before;
  try {
    return await job();
  } finally {
    setTimeout(done, PAUSE);
  }
}

export type Got = { status: number; bytes: Uint8Array; type: string; url: string } | { error: string; blocked?: boolean };
const robots = new Map<string, Promise<string>>();
// Origins whose robots.txt could not be read this run: "do not read" for now, not a vendor's choice.
export const robotsUnread = new Set<string>();
// RFC 9309: a missing robots.txt (4xx) allows everything; one that cannot be read (5xx, network) allows nothing.
export const robotsFor = (origin: string) => {
  if (!robots.has(origin))
    robots.set(origin, (async () => {
      const r = await raw(`${origin}/robots.txt`, 64 * 1024);
      if ("error" in r || r.status >= 500) return (robotsUnread.add(origin), "User-agent: *\nDisallow: /");
      return r.status >= 400 ? "" : new TextDecoder().decode(r.bytes);
    })());
  return robots.get(origin)!;
};
export const allowed = async (url: URL) => robotsAllow(await robotsFor(url.origin), url.pathname + url.search);

// A host that answered with a bot challenge is not asked anything else in this run.
export const challenged = new Set<string>();

// One GET, no redirects followed. A body over `cap` is refused, or with `cut` kept up to `cap` (a page's links are near
// its top, and some home pages run to megabytes).
export async function raw(url: string, cap = MAX_BYTES, cut = false): Promise<Got> {
  const u = new URL(url);
  return turn(u.host, async () => {
    if (challenged.has(u.host)) return { error: "this host showed a bot challenge earlier", blocked: true };
    try {
      requests++;
      const res = await fetch(u, { headers: { "user-agent": UA, accept: "*/*" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > cap && !cut) {
        await res.body?.cancel();
        return { error: `too large (${len} bytes)` };
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      for (;;) {
        const part = reader ? await reader.read() : { done: true as const, value: undefined };
        if (part.done) break;
        chunks.push(part.value);
        size += part.value.length;
        if (size > cap) {
          await reader!.cancel(); // the rest is not needed
          if (!cut) return { error: "too large" };
          break;
        }
      }
      const bytes = Buffer.concat(chunks);
      const text = res.status >= 400 ? new TextDecoder().decode(bytes.subarray(0, 4000)).toLowerCase() : "";
      // A 429 is a host asking us to stop, and some bot checks answer with it: either way, nothing more is asked there.
      // Imperva's bot check (Incapsula) answers 200 with a short page that loads its script; that is a challenge too.
      const small = bytes.length < 4000 && /_incapsula_resource/i.test(new TextDecoder().decode(bytes));
      if (res.status === 429 || res.headers.get("cf-mitigated") === "challenge" || small || /just a moment|captcha|challenge-platform|access denied/.test(text))
        return (challenged.add(u.host), { error: `bot challenge (${res.status})`, blocked: true });
      return { status: res.status, bytes, type: res.headers.get("content-type") ?? "", url: res.headers.get("location") ? new URL(res.headers.get("location")!, u).href : u.href };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
}

// A GET that follows up to four redirects, asking robots.txt at every hop unless the address was linked by the site.
export async function get(url: string, linked: boolean, log: string[], cut = false): Promise<Got> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(at);
    if (u.protocol !== "https:") return { error: "not https" };
    if (!linked && !(await allowed(u))) {
      // A robots.txt behind a bot challenge counts as "do not read", and is reported as the challenge it was.
      log.push(`${challenged.has(u.host) ? "challenge" : "robots"}: ${at}`);
      return { error: "robots.txt", blocked: true };
    }
    const r = await raw(at, cut ? PAGE_BYTES : MAX_BYTES, cut);
    if ("error" in r) {
      log.push(`${r.blocked ? "challenge" : "error"}: ${at} (${r.error})`);
      return r;
    }
    if (r.status >= 300 && r.status < 400 && r.url !== at) {
      at = r.url;
      continue;
    }
    log.push(r.status === 401 || r.status === 403 ? `refused ${r.status}: ${at}` : `${r.status} ${at} ${r.bytes.length}`);
    return r;
  }
  return { error: "too many redirects" };
}
