// Check a statuswire.yaml against the vendor catalogue.
//   pnpm wall:check path/to/statuswire.yaml            a short report; exit 1 if anything is wrong
//   pnpm wall:check path/to/statuswire.yaml --json     the same, as JSON, for agents
//   --catalog <file or https address of /v1/vendors.json>   check against another catalogue (the only network use)
// Without --catalog it reads this checkout's catalogue and makes no network request.
import { readFile } from "node:fs/promises";
import { POPULAR } from "../lib/feeds.ts";
import { checkWall, type Vendor } from "../lib/wall-file.ts";

const args: string[] = process.argv.slice(2);
const json = args.includes("--json");
const at = args.indexOf("--catalog");
const from = at >= 0 ? args[at + 1] : undefined;
const path = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--catalog") ?? "";
const fail = (message: string): never => {
  console.error(message);
  return process.exit(2) as never;
};
if (!path || (at >= 0 && !from)) fail("Usage: pnpm wall:check path/to/statuswire.yaml [--json] [--catalog file-or-url]");

const load = async (src: string): Promise<Vendor[]> => {
  const body = /^https?:\/\//.test(src) ? await (await fetch(src)).text() : await readFile(src, "utf8");
  const data = JSON.parse(body) as Vendor[] | { vendors: Vendor[] };
  return Array.isArray(data) ? data : data.vendors;
};

const text = await readFile(path, "utf8").catch(() => fail(`Cannot read ${path}`));
const r = checkWall(text, from ? await load(from) : POPULAR);

if (json) console.log(JSON.stringify(r, null, 2));
else {
  const at = (l?: number) => (l ? `line ${l}: ` : "");
  const w = r.wall;
  if (w) {
    const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
    console.log(`${path} is valid: ${n(w.services.length, "service")}, ${n(w.custom.length, "custom feed")}, ${n(w.alerts.length, "alert destination")}, ${n(w.inbound.length, "inbound source")}`);
    console.log(`  services: ${r.matched.map((m) => `${m.name} (${m.id})`).join(", ") || "none"}`);
    if (w.custom.length) console.log(`  custom:   ${w.custom.map((c) => `${c.name} <${c.url}>`).join(", ")}`);
    for (const a of w.alerts)
      console.log(`  alert:    ${a.type} ${a.secret_env ? `via $${a.secret_env}` : `to ${a.to?.join(", ")}`}, ${a.services === "all" ? "all services" : a.services.join(", ")}, ${a.maintenance ? "incidents and maintenance" : "incidents only"}`);
  } else console.log(`${path} has ${r.errors.length} ${r.errors.length === 1 ? "problem" : "problems"}:`);
  for (const e of r.errors) console.log(`  error    ${at(e.line)}${e.message}`);
  for (const x of r.warnings) console.log(`  warning  ${at(x.line)}${x.message}`);
}
process.exit(r.ok ? 0 : 1);
