// Run: node --experimental-strip-types --no-warnings scripts/outbound.check.ts
// Every outside address written in the source must be in outbound.json, with what it is for.
// TRUST.md points at that list, so a new connection cannot be added without changing it.
// ponytail: sees literal addresses only. One built from pieces at run time is not seen, and vendor
// addresses are data (the catalogue), not code, so those files are skipped.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const SKIP = /\.check\.(ts|js)$|^lib\/feeds\.ts$|^lib\/samples\//;
const files = execSync("git ls-files -co --exclude-standard", { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(ts|tsx|mjs|js|css|jsonc)$/.test(f) && !SKIP.test(f) && existsSync(f));
const listed = JSON.parse(readFileSync("outbound.json", "utf8")) as Record<string, string>;
const seen = new Map<string, string>();
for (const f of files)
  for (const m of readFileSync(f, "utf8").matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) seen.set(m[1].toLowerCase(), f);

const unlisted = [...seen].filter(([host]) => !(host in listed));
const stale = Object.keys(listed).filter((host) => !seen.has(host));
for (const [host, f] of unlisted) console.error(`outbound: ${f} names ${host}, which is not in outbound.json`);
for (const host of stale) console.error(`outbound: ${host} is in outbound.json but no longer in the source`);
if (unlisted.length || stale.length) process.exit(1);
console.log("outbound: all checks passed");
