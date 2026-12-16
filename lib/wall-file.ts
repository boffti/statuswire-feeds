// statuswire.yaml: one file that describes a firm's whole wall. This checks it against the vendor catalogue.
// Pure: text and catalogue in, a verdict out. No file system, no network. See docs/statuswire-yaml.md.
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Node, type Pair, type YAMLMap } from "yaml";

export type Vendor = { id: string; name: string; domain?: string; page?: string };
export type Problem = { line?: number; message: string };
export type AlertType = (typeof ALERT_TYPES)[number];
// `services` lists wall ids (catalogue ids and `custom:<url>`), or "all".
export type Alert = { type: AlertType; secret_env?: string; to?: string[]; services: string[] | "all"; maintenance: boolean };
// The same shape the dashboard keeps in browser storage (ids, custom, pins, order), plus alerts and inbound.
export type Wall = {
  version: 1;
  services: string[];
  custom: { id: string; name: string; url: string }[];
  pins: Record<string, string[]>;
  order: string[];
  alerts: Alert[];
  inbound: { name: string }[];
};
export type Checked = {
  ok: boolean;
  wall: Wall | null; // null when there are errors
  matched: { written: string; id: string; name: string; line?: number }[];
  unmatched: { written: string; line?: number; suggestions: { id: string; name: string }[] }[];
  errors: Problem[];
  warnings: Problem[];
};

export const ALERT_TYPES = ["slack", "teams", "discord", "webhook", "email"] as const;
const TOP = ["version", "services", "custom", "pins", "order", "alerts", "inbound"];
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Things that are secrets, wherever they appear. The file names where a secret lives; it never holds one.
const SECRET_SHAPES: [RegExp, string][] = [
  [/hooks\.slack\.com\/(services|workflows|triggers)\//i, "a Slack webhook address"],
  [/discord(app)?\.com\/api\/webhooks\//i, "a Discord webhook address"],
  [/\.webhook\.office\.com\/|outlook\.office(365)?\.com\/webhook|logic\.azure\.com.*[?&]sig=/i, "a Teams webhook address"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, "a GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}/, "a Stripe key"],
  [/\bsk-[A-Za-z0-9_-]{20,}/, "an API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/^bearer\s+\S{8,}/i, "a bearer token"],
];
const SECRET_PARAM = /^(token|access_token|api[-_]?key|key|secret|sig|signature|password|pass|auth|code)$/i;

// What a value would reveal, as a reason, or null. Never returns the value itself.
export function secretIn(s: string): string | null {
  for (const [re, what] of SECRET_SHAPES) if (re.test(s)) return what;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.password || u.username) return "an address with a user name or password in it";
      for (const k of u.searchParams.keys()) if (SECRET_PARAM.test(k)) return `an address carrying a "${k}" parameter`;
      // A long random path segment is how most chat webhooks carry their token.
      if (u.pathname.split("/").some(random)) return "an address with what looks like a token in its path";
    } catch {}
    return null;
  }
  return random(s) ? "a long random string that looks like a key or token" : null;
}
// 32+ characters with no spaces, mixing letters and digits: a key, not a name.
const random = (s: string) => s.length >= 32 && !ENV_NAME.test(s) && /^[A-Za-z0-9_\-+/=.]+$/.test(s) && /[0-9]/.test(s) && /[a-z]/i.test(s) && !/^[a-z]+(-[a-z]+)*$/.test(s);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function distance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

// The closest catalogue entries to a name that matched nothing: containment first, then spelling distance.
export function suggest(written: string, catalog: Vendor[], n = 3) {
  const q = norm(written);
  if (!q) return [];
  const keys = (v: Vendor) => [v.id, v.name, v.domain?.split(".")[0] ?? ""].map(norm).filter(Boolean);
  return catalog
    .map((v) => {
      const ks = keys(v);
      const score = ks.some((k) => k.includes(q) || q.includes(k)) ? 0 : Math.min(...ks.map((k) => distance(q, k) / Math.max(q.length, k.length)));
      return { v, score };
    })
    .filter((x) => x.score <= 0.4)
    .sort((a, b) => a.score - b.score || a.v.name.localeCompare(b.v.name))
    .slice(0, n)
    .map(({ v }) => ({ id: v.id, name: v.name }));
}

export function checkWall(text: string, catalog: Vendor[]): Checked {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const matched: Checked["matched"] = [];
  const unmatched: Checked["unmatched"] = [];
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true, prettyErrors: false });
  const line = (n?: Node | Pair | null) => {
    const r = n && "range" in n ? n.range : n && "key" in n ? (n.key as Node | null)?.range : undefined;
    return r ? lc.linePos(r[0]).line : undefined;
  };
  const err = (n: Node | Pair | null | undefined, message: string) => errors.push({ line: line(n), message });
  const warn = (n: Node | Pair | null | undefined, message: string) => warnings.push({ line: line(n), message });
  const byLine = (a: Problem, b: Problem) => (a.line ?? 0) - (b.line ?? 0);
  const done = (wall: Wall | null): Checked => ({ ok: !errors.length, wall: errors.length ? null : wall, matched, unmatched, errors: errors.sort(byLine), warnings: warnings.sort(byLine) });

  for (const e of doc.errors) if (!errors.some((x) => x.message === e.message && x.line === lc.linePos(e.pos[0]).line)) errors.push({ line: lc.linePos(e.pos[0]).line, message: e.code === "DUPLICATE_KEY" ? "This key appears twice" : e.message });
  for (const w of doc.warnings) warnings.push({ line: lc.linePos(w.pos[0]).line, message: w.message });
  if (errors.length) return done(null);

  // Secrets first, across the whole file, keys and values alike. The value is never repeated back.
  const scan = (n: unknown): void => {
    if (isScalar(n)) {
      if (typeof n.value === "string") {
        const what = secretIn(n.value);
        if (what) err(n, `This looks like ${what}. statuswire.yaml must never hold a secret: put it in an environment variable and name that variable in secret_env`);
      }
    } else if (isMap(n)) for (const p of n.items) (scan(p.key), scan(p.value));
    else if (isSeq(n)) n.items.forEach(scan);
  };
  scan(doc.contents);

  const root = doc.contents;
  if (!isMap(root)) {
    err(root, root ? "The file must be a set of keys (version, services, ...)" : "The file is empty");
    return done(null);
  }
  const pairs = (m: YAMLMap, where: string, allowed: string[]) => {
    const out = new Map<string, Pair<Node, Node | null>>();
    for (const p of m.items as Pair<Node, Node | null>[]) {
      const k = isScalar(p.key) ? String(p.key.value) : "";
      if (!allowed.includes(k)) err(p, `${where}: unknown key "${k}". Allowed: ${allowed.join(", ")}`);
      else out.set(k, p);
    }
    return out;
  };
  const str = (n: Node | null | undefined, what: string): string | null => {
    if (isScalar(n) && typeof n.value === "string" && n.value.trim()) return n.value.trim();
    err(n, isMap(n) ? `${what} is missing` : `${what} must be text`);
    return null;
  };
  const list = (n: Node | null | undefined, what: string) => {
    if (n == null || (isScalar(n) && n.value == null)) return [];
    if (isSeq(n)) return n.items as Node[];
    err(n, `${what} must be a list`);
    return [];
  };

  const top = pairs(root, "top level", TOP);
  const ver = top.get("version")?.value;
  if (!isScalar(ver) || ver.value !== 1) err(ver ?? root, ver ? "version must be 1" : "version: 1 is missing from the top of the file");

  // services: catalogue ids. A name or domain is accepted with a nudge towards the id.
  const byId = new Map(catalog.map((v) => [v.id, v]));
  const byLoose = new Map<string, Vendor>();
  for (const v of catalog) for (const k of [v.id, v.name, v.domain ?? ""]) if (norm(k) && !byLoose.has(norm(k))) byLoose.set(norm(k), v);
  const services: string[] = [];
  for (const n of list(top.get("services")?.value, "services")) {
    const w = str(n, "Each service");
    if (!w) continue;
    const v = byId.get(w) ?? byLoose.get(norm(w));
    if (!v) {
      const suggestions = suggest(w, catalog);
      unmatched.push({ written: w, line: line(n), suggestions });
      err(n, `services: "${w}" is not in the catalogue.${suggestions.length ? ` Closest: ${suggestions.map((s) => `${s.id} (${s.name})`).join(", ")}.` : ""} If it is not there, add it under custom with its feed address`);
      continue;
    }
    if (v.id !== w) warn(n, `services: "${w}" matched ${v.name}; write it as its id, ${v.id}`);
    if (services.includes(v.id)) err(n, `services: ${v.name} (${v.id}) is listed twice`);
    else (services.push(v.id), matched.push({ written: w, id: v.id, name: v.name, line: line(n) }));
  }

  // custom: feeds the catalogue does not cover. Their wall id is the one the dashboard gives them.
  const custom: Wall["custom"] = [];
  const pageHost = new Map(catalog.flatMap((v) => (v.page ? [[hostOf(v.page), v] as const] : [])));
  for (const n of list(top.get("custom")?.value, "custom")) {
    if (!isMap(n)) {
      err(n, "Each custom feed needs a name and a url");
      continue;
    }
    const f = pairs(n, "custom", ["name", "url"]);
    const name = str(f.get("name")?.value ?? n, "custom: name");
    const raw = str(f.get("url")?.value ?? n, "custom: url");
    if (!name || !raw) continue;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      err(f.get("url")!.value, `custom: "${name}" has a url that is not a web address`);
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      err(f.get("url")!.value, `custom: "${name}" must use an https:// address`);
      continue;
    }
    if (u.protocol === "http:") warn(f.get("url")!.value, `custom: "${name}" uses http://; anyone on the way can change what it says`);
    const twin = pageHost.get(u.hostname);
    if (twin) warn(n, `custom: "${name}" looks like ${twin.name}, which the catalogue already reads; list it under services as ${twin.id}`);
    if (custom.some((c) => c.name.toLowerCase() === name.toLowerCase())) err(n, `custom: the name "${name}" is used twice`);
    else if (custom.some((c) => c.url === u.href)) err(n, `custom: ${u.href} is listed twice`);
    else if (byId.has(name)) err(n, `custom: "${name}" is a catalogue id; give the custom feed another name`);
    else custom.push({ id: `custom:${u.href}`, name, url: u.href });
  }

  // A reference to something on the wall: a service id or a custom feed's name. Returns its wall id.
  const wallId = (n: Node, where: string): string | null => {
    const w = str(n, `${where}: each entry`);
    if (!w) return null;
    if (services.includes(w)) return w;
    const c = custom.find((x) => x.name.toLowerCase() === w.toLowerCase());
    if (c) return c.id;
    const v = byId.get(w) ?? byLoose.get(norm(w));
    err(n, v && services.includes(v.id) ? `${where}: write ${v.name} as its id, ${v.id}` : `${where}: "${w}" is not on this wall. Add it to services or custom first`);
    return null;
  };

  // pins: per catalogue service, the parts the firm depends on, as "Part" or "Group / Part".
  const pins: Wall["pins"] = {};
  const pinNode = top.get("pins")?.value;
  if (pinNode != null && !(isScalar(pinNode) && pinNode.value == null)) {
    if (!isMap(pinNode)) err(pinNode, "pins must map a service id to a list of its parts");
    else
      for (const p of pinNode.items as Pair<Node, Node | null>[]) {
        const id = wallId(p.key, "pins");
        if (!id) continue;
        if (id.startsWith("custom:")) {
          err(p, "pins: a custom feed has no list of parts to pin");
          continue;
        }
        const parts: string[] = [];
        for (const n of list(p.value, `pins: ${id}`)) {
          const part = str(n, `pins: ${id}: each part`);
          if (part && parts.includes(part)) err(n, `pins: ${id}: "${part}" is listed twice`);
          else if (part) parts.push(part);
        }
        if (parts.length) pins[id] = parts;
      }
  }

  // order: the wall's arrangement. Anything left out keeps its place after the listed ones.
  const order: string[] = [];
  for (const n of list(top.get("order")?.value, "order")) {
    const id = wallId(n, "order");
    if (id && order.includes(id)) err(n, `order: "${String((n as { value?: unknown }).value)}" is listed twice`);
    else if (id) order.push(id);
  }

  // alerts: where to send word, and where the secret for that lives. Never the secret itself.
  const alerts: Alert[] = [];
  for (const n of list(top.get("alerts")?.value, "alerts")) {
    if (!isMap(n)) {
      err(n, "Each alert needs a type");
      continue;
    }
    const a = pairs(n, "alerts", ["type", "secret_env", "to", "services", "maintenance"]);
    const type = str(a.get("type")?.value ?? n, "alerts: type") as AlertType | null;
    if (!type) continue;
    if (!ALERT_TYPES.includes(type)) {
      err(a.get("type")!.value, `alerts: type "${type}" is not one of ${ALERT_TYPES.join(", ")}`);
      continue;
    }
    const alert: Alert = { type, services: "all", maintenance: false };
    if (type === "email") {
      if (a.has("secret_env")) err(a.get("secret_env"), "alerts: email needs no secret_env; the server's mail settings send it");
      const to = list(a.get("to")?.value, "alerts: to");
      if (!to.length) err(a.get("to") ?? n, "alerts: email needs a list of addresses under to");
      alert.to = to.flatMap((x) => {
        const t = str(x, "alerts: each address");
        if (t && !EMAIL.test(t)) err(x, `alerts: "${t}" is not an email address`);
        return t ? [t] : [];
      });
    } else {
      if (a.has("to")) err(a.get("to"), `alerts: ${type} sends to the address held in secret_env, not to`);
      const env = a.get("secret_env")?.value;
      const name = env ? str(env, "alerts: secret_env") : null;
      if (!env) err(n, `alerts: ${type} needs secret_env, the name of the environment variable that holds its webhook address`);
      else if (name && !ENV_NAME.test(name) && !secretIn(name)) err(env, `alerts: secret_env names an environment variable, like STATUSWIRE_SLACK_WEBHOOK; "${name}" is not one`);
      else if (name && ENV_NAME.test(name)) alert.secret_env = name;
    }
    const svc = a.get("services")?.value;
    if (svc && !(isScalar(svc) && svc.value === "all")) {
      const ids = list(svc, "alerts: services").map((x) => wallId(x, "alerts: services")).filter((x): x is string => !!x);
      if (new Set(ids).size !== ids.length) err(svc, "alerts: services lists the same service twice");
      if (!ids.length) err(svc, "alerts: services is empty; write all, or list services");
      alert.services = [...new Set(ids)];
    }
    const m = a.get("maintenance")?.value;
    if (m) {
      if (!isScalar(m) || typeof m.value !== "boolean") err(m, "alerts: maintenance must be true or false");
      else alert.maintenance = m.value;
    }
    alerts.push(alert);
  }

  // inbound: private sources (a firm's own systems) that will post to the wall. Only named for now.
  const inbound: Wall["inbound"] = [];
  for (const n of list(top.get("inbound")?.value, "inbound")) {
    const f = isMap(n) ? pairs(n, "inbound", ["name"]) : null;
    const name = f ? str(f.get("name")?.value ?? n, "inbound: name") : (err(n, "Each inbound source needs a name"), null);
    if (!name) continue;
    if (inbound.some((x) => x.name.toLowerCase() === name.toLowerCase())) err(n, `inbound: "${name}" is listed twice`);
    else inbound.push({ name });
  }

  if (!services.length && !custom.length && !unmatched.length) err(root, "The wall is empty: list at least one service or custom feed");
  return done({ version: 1, services, custom, pins, order, alerts, inbound });
}

function hostOf(s: string) {
  try {
    return new URL(s).hostname;
  } catch {
    return "";
  }
}
