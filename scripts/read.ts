// Run the reader on this machine, with a folder standing in for the database and the file store.
//   node --experimental-strip-types scripts/read.ts           one pass
//   node --experimental-strip-types scripts/read.ts --watch   one pass a minute, like the hosted reader
// Everything lands in .reader/: rows.json (what is known), history/ (incidents), public/v1/current.json (the snapshot).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { POPULAR } from "../lib/feeds.ts";
import { cycle, type Env, type Row } from "../lib/reader.ts";

const DIR = ".reader";
const write = async (path: string, body: string) => (await mkdir(dirname(path), { recursive: true }), writeFile(path, body));
const rows = async (): Promise<Row[]> => JSON.parse(await readFile(`${DIR}/rows.json`, "utf8").catch(() => "[]"));

const env: Env = {
  db: {
    rows,
    save: async (changed) => {
      const all = new Map((await rows()).map((r) => [r.id, r]));
      changed.forEach((r) => all.set(r.id, r));
      await write(`${DIR}/rows.json`, JSON.stringify([...all.values()], null, 1));
    },
    // ponytail: the latest read replaces the file; a real database keeps incidents that have left the feed
    record: (vendor, items) => write(`${DIR}/history/${vendor}.json`, JSON.stringify(items)),
  },
  files: { put: (path, body) => write(`${DIR}/public/${path}`, body) },
  clock: { now: () => Date.now() },
  fetch,
};

async function pass() {
  const t = Date.now();
  const out = await cycle(env, POPULAR, 400); // no per-request limit on a laptop, so read everyone on the first pass
  const all = await rows();
  const count = (f: (r: Row) => boolean) => all.filter(f).length;
  console.log(
    `${new Date().toISOString().slice(11, 19)}  read ${out.read}, changed ${out.changed}, ${out.published ? "published" : "nothing to publish"}, ${((Date.now() - t) / 1000).toFixed(1)}s` +
      `  |  ${count((r) => !r.unread && r.state === "ok")} ok, ${count((r) => !r.unread && r.state === "incident")} incident, ${count((r) => !r.unread && r.state === "maintenance")} maintenance, ${count((r) => !!r.unread)} unread`,
  );
}

await pass();
if (process.argv.includes("--watch")) setInterval(pass, 60_000);
