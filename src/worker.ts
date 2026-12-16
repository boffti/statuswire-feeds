// statuswire-feeds on Cloudflare. A cron trigger runs one reader pass a minute; the fetch handler serves
// what the reader published. All the logic lives in lib/, which knows nothing about Cloudflare.
import { POPULAR } from "../lib/feeds.ts";
import { cycle, DETAIL_DAYS, detail, SNAPSHOT } from "../lib/reader.ts";
import { d1, r2 } from "./d1.ts";

type Bindings = { DB: D1Database; FILES: R2Bucket };

// Sent with every answer. Public data: any site may read it, and nobody need ask more than twice a minute.
const PUBLIC = { "access-control-allow-origin": "*", "cache-control": "public, max-age=30" };
const json = (body: string) => new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...PUBLIC } });

// The catalogue, as the world sees it: who is covered and where their status page is. Not how we read them.
const KNOWN = new Set(POPULAR.map((v) => v.id));
const VENDORS = JSON.stringify({ v: 1, vendors: POPULAR.map(({ id, name, category, page, domain }) => ({ id, name, category, page, ...(domain && { domain }) })) });

export default {
  // ponytail: nothing stops a pass that runs over a minute from overlapping the next, and the older one
  // then saves last. Passes take seconds; take a lock (a row in D1) if the logs ever show one near a minute.
  async scheduled(_controller, env) {
    // The runtime's fetch has to be called as a plain function, so it is wrapped and not handed over as is.
    const out = await cycle({ db: d1(env.DB, Date.now), files: r2(env.FILES), clock: { now: Date.now }, fetch: (input, init) => fetch(input, init) }, POPULAR);
    console.log(`read ${out.read}, changed ${out.changed}, ${out.published ? "published" : "nothing to publish"}`);
  },

  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Read only", { status: 405, headers: { allow: "GET, HEAD" } });
    const path = new URL(request.url).pathname.replace(/^\/+/, "");
    if (path === "v1/vendors.json") return json(VENDORS);
    if (path === SNAPSHOT) {
      // ponytail: every request reads R2. Put the bucket on a custom domain, or use the Cache API, when traffic makes that matter.
      const file = await env.FILES.get(SNAPSHOT);
      return file ? json(await file.text()) : new Response("The reader has not published yet", { status: 503, headers: { "retry-after": "60", ...PUBLIC } });
    }
    // One vendor's state and recent history, built from the database on each request.
    // ponytail: two D1 reads per request. Turn on Workers Caching (`cache.enabled` in wrangler.jsonc) so the
    // max-age above is honoured at the edge before traffic makes that matter.
    const one = /^v1\/vendors\/(.+)\.json$/.exec(path)?.[1];
    if (one && KNOWN.has(one)) {
      const now = Date.now();
      try {
        const { row, incidents } = await d1(env.DB, () => now).history(one, now - DETAIL_DAYS * 86_400_000);
        return json(JSON.stringify(detail(one, row, incidents, now)));
      } catch (e) {
        console.error(`detail for ${one} could not be read: ${e instanceof Error ? e.message : e}`);
        return new Response("The history could not be read just now", { status: 503, headers: { "retry-after": "60", ...PUBLIC } });
      }
    }
    return new Response("Not found. Try /v1/current.json, /v1/vendors.json or /v1/vendors/<id>.json", { status: 404, headers: PUBLIC });
  },
} satisfies ExportedHandler<Bindings>;
