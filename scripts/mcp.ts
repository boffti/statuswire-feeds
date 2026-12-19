// The same MCP server as the worker's /mcp (lib/mcp.ts), on this machine over stdio, for an MCP app that starts a
// local command. It reads the public files of any statuswire-feeds copy:
//   node --experimental-strip-types scripts/mcp.ts                                 the hosted copy
//   node --experimental-strip-types scripts/mcp.ts --from http://localhost:8787    your own worker, or `pnpm dev`
//   node --experimental-strip-types scripts/mcp.ts --from .reader/public           the folder `pnpm read` writes
// A folder has no history (only the worker builds /v1/vendors/<id>.json), so vendor_history fails there.
// stdout carries the protocol, so nothing else is printed on it.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { mcpServer, type Current, type Detail, type Source } from "../lib/mcp.ts";

const at = process.argv.indexOf("--from");
const from = (at > 0 ? process.argv[at + 1] : "https://feeds.statuswire.foo").replace(/\/+$/, "");
const web = /^https?:\/\//.test(from);
const UA = "statuswire-mcp/1.0 (+local)";

async function get(path: string): Promise<string | undefined> {
  if (!web) return readFile(`${from}/${path}`, "utf8").catch((e) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
  const res = await fetch(`${from}/${path}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
  if (res.status === 503 || res.status === 404) return undefined;
  if (!res.ok) throw new Error(`${from} answered ${res.status}`);
  return res.text();
}

const source: Source = {
  current: async () => {
    const body = await get("v1/current.json");
    return body ? (JSON.parse(body) as Current) : undefined;
  },
  vendor: async (id) => {
    const body = await get(`v1/vendors/${id}.json`);
    if (!body) throw new Error(`${from} has no history for ${id}`);
    return JSON.parse(body) as Detail;
  },
};

serveStdio(() => mcpServer(source, web ? from : `file://${resolve(from)}`, (line) => process.stderr.write(`${line}\n`)));
