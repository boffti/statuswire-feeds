// Run: node --experimental-strip-types --no-warnings scripts/numbers.check.ts
// lib/numbers.json gives each catalogue vendor a number for good: shared wall links hold these numbers, so one that
// changes or is handed to another vendor would make old links show the wrong services. The file only ever grows.
// A new vendor takes the next number; a removed vendor keeps its line. The dashboard keeps a copy of this file.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { POPULAR } from "../lib/feeds.ts";

const FILE = "lib/numbers.json";
const now = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, number>;
const values = Object.values(now);
const problems: string[] = [];

for (const v of POPULAR) if (!(v.id in now)) problems.push(`${v.id} has no number; give it ${values.length}`);
for (const [id, n] of Object.entries(now)) if (!Number.isInteger(n) || n < 0 || n >= values.length) problems.push(`${id}: ${n} is not one of 0 to ${values.length - 1}`);
if (new Set(values).size !== values.length) problems.push("a number is used by two vendors");

// Against what is committed here, and against where this branch left main: every earlier line is still there, unchanged.
// ponytail: sees only those two versions, not the whole history; a line dropped and re-added between them is not seen.
const earlier = (ref: string) => {
  try {
    return JSON.parse(execSync(`git show ${ref}:${FILE}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as Record<string, number>;
  } catch {
    return undefined;
  }
};
let base = "";
try {
  base = execSync("git merge-base HEAD origin/main", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {}
for (const ref of ["HEAD", base].filter(Boolean)) {
  const was = earlier(ref);
  if (!was) continue;
  for (const [id, n] of Object.entries(was)) {
    if (!(id in now)) problems.push(`${id} (${n}) was removed; a removed vendor keeps its number`);
    else if (now[id] !== n) problems.push(`${id} was ${n} at ${ref.slice(0, 7)} and is now ${now[id]}; numbers never change`);
  }
}

for (const p of new Set(problems)) console.error(`numbers: ${p}`);
if (problems.length) process.exit(1);
console.log("numbers: all checks passed");
