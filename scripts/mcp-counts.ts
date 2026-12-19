// Prints the MCP server's usage counts (src/counts.ts) for the last 30 days: calls per tool per day, the vendors asked
// about most, and the sizes of the lists current_problems was given. Read-only; the counts have no public address.
//   pnpm mcp:counts            the local database, the one `pnpm dev` writes
//   pnpm mcp:counts --remote   the deployed database; run it yourself, signed in with your own `wrangler login`
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const remote = process.argv.includes("--remote");
const WRANGLER = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));
const SINCE = "day >= date('now', '-29 days')"; // today and the 29 days before, UTC

function query(sql: string): Record<string, string | number>[] {
  const out = execFileSync(WRANGLER, ["d1", "execute", "statuswire", remote ? "--remote" : "--local", "--json", "--command", sql], {
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return (JSON.parse(out) as { results: Record<string, string | number>[] }[])[0].results;
}

function table(title: string, rows: Record<string, string | number>[]) {
  console.log(`\n${title}`);
  if (!rows.length) return console.log("  (none)");
  const cols = Object.keys(rows[0]);
  const width = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const line = (cells: string[]) => `  ${cells.map((s, i) => (typeof rows[0][cols[i]] === "number" ? s.padStart(width[i]) : s.padEnd(width[i]))).join("  ")}`;
  console.log(line(cols));
  for (const r of rows) console.log(line(cols.map((c) => String(r[c]))));
}

const outcomes = "SUM(CASE outcome WHEN 'ok' THEN count ELSE 0 END) AS ok, SUM(CASE outcome WHEN 'error' THEN count ELSE 0 END) AS error, SUM(CASE outcome WHEN 'refused' THEN count ELSE 0 END) AS refused, SUM(count) AS total";
console.log(`MCP usage counts, ${remote ? "deployed" : "local"} database, last 30 days (UTC)`);
table("Totals", query(`SELECT kind, name, ${outcomes} FROM mcp_counts WHERE ${SINCE} GROUP BY kind, name ORDER BY kind DESC, total DESC`));
table("Per day", query(`SELECT day, kind, name, ${outcomes} FROM mcp_counts WHERE ${SINCE} GROUP BY day, kind, name ORDER BY day DESC, kind DESC, total DESC`));
table("Vendors asked about (top 20)", query(`SELECT vendor, SUM(CASE name WHEN 'vendor_status' THEN count ELSE 0 END) AS status, SUM(CASE name WHEN 'vendor_history' THEN count ELSE 0 END) AS history, SUM(CASE name WHEN 'find_vendor' THEN count ELSE 0 END) AS find, SUM(count) AS total FROM mcp_counts WHERE vendor <> '' AND ${SINCE} GROUP BY vendor ORDER BY total DESC, vendor LIMIT 20`));
table("current_problems, by number of ids passed", query(`SELECT list AS ids, SUM(count) AS calls FROM mcp_counts WHERE list <> '' AND ${SINCE} GROUP BY list ORDER BY CASE list WHEN 'none' THEN 0 WHEN '1-10' THEN 1 WHEN '11-50' THEN 2 ELSE 3 END`));
