// statuswire-feeds on Cloudflare. A cron trigger runs one reader pass a minute; the fetch handler serves
// what the reader published. All the logic lives in lib/, which knows nothing about Cloudflare.
import { POPULAR } from "../lib/feeds.ts";
import { cycle, SNAPSHOT } from "../lib/reader.ts";
import { d1, r2, type Sql } from "./d1.ts";

type Bindings = { DB: D1Database; FILES: R2Bucket };

const OPEN = { "access-control-allow-origin": "*", "cache-control": "public, max-age=30" }; // public data: any site may read it
const json = (body: string, extra: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...OPEN, ...extra } });

// The catalogue, as the world sees it: who is covered and where their status page is. Not how we read them.
const VENDORS = JSON.stringify({ v: 1, vendors: POPULAR.map(({ id, name, category, page, domain }) => ({ id, name, category, page, ...(domain && { domain }) })) });

export default {
  async scheduled(_controller, env, ctx) {
    const now = () => Date.now();
    const pass = cycle({ db: d1(env.DB as unknown as Sql, now), files: r2(env.FILES), clock: { now }, fetch: (input, init) => fetch(input, init) }, POPULAR).then((out) =>
      console.log(`read ${out.read}, changed ${out.changed}, ${out.published ? "published" : "nothing to publish"}`),
    );
    ctx.waitUntil(pass);
    await pass;
  },

  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Read only", { status: 405, headers: { allow: "GET, HEAD" } });
    const path = new URL(request.url).pathname.replace(/^\/+/, "");
    if (path === "v1/vendors.json") return json(VENDORS);
    if (path === SNAPSHOT) {
      // ponytail: every request reads R2. Put the bucket on a custom domain, or use the Cache API, when traffic makes that matter.
      const file = await env.FILES.get(SNAPSHOT);
      return file ? json(await file.text(), { etag: file.httpEtag }) : new Response("The reader has not published yet", { status: 503, headers: { "retry-after": "60", ...OPEN } });
    }
    return new Response("Not found. Try /v1/current.json or /v1/vendors.json", { status: 404, headers: OPEN });
  },
} satisfies ExportedHandler<Bindings>;
