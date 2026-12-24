// Run: node cli/statuswire.check.js
// The statuswire command, run as a person or a CI job runs it: a process with arguments and an environment, asking a
// server over a real socket. Plain JavaScript with no dependencies, so CI can also run it on the oldest Node it claims.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("statuswire.js", import.meta.url));
const AT = "2026-12-23T14:05:00.000Z";
const before = (minutes) => new Date(Date.parse(AT) - minutes * 60_000).toISOString();

let reply = () => ({}); // what the server answers: an object, or a function of the response
let asked = []; // what it was sent
const server = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  asked.push({ method: req.method, url: req.url, headers: req.headers, body: body && JSON.parse(body) });
  const out = reply(res);
  if (out) res.writeHead(out.status ?? 200, { "content-type": "application/json" }).end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const FROM = `http://127.0.0.1:${server.address().port}`;

// Only what is given here is in the environment: none of this machine's own CI variables.
function run(args, env = {}, node = []) {
  asked = [];
  return new Promise((ok) => {
    const child = spawn(process.execPath, [...node, FILE, ...args], { env: { STATUSWIRE_FROM: FROM, ...env } });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const hung = setTimeout(() => child.kill(), 20_000); // then `code` is null, which no check expects
    child.on("close", (code) => (clearTimeout(hung), ok({ code, out, err })));
  });
}
const says = (command, services, extra = {}) => (reply = () => ({ body: { v: 1, at: AT, published: before(1), ...(command === "why" && { from: before(60) }), services, ...extra } }));

const stripe = { id: "stripe", name: "Stripe", page: "https://status.stripe.com", state: "incident", open: [{ title: "Elevated API errors", kind: "incident", phase: "Investigating", at: before(50), updated: before(12), link: "https://status.stripe.com/incidents/x" }] };
const npm = { id: "npm", name: "npm", page: "https://status.npmjs.org", state: "ok" };
const unread = { id: "slack", name: "Slack", page: "https://slack-status.com", state: "unknown", reason: "The status page answered 503", last_known: "ok" };
const works = { id: "github", name: "GitHub", page: "https://www.githubstatus.com", state: "maintenance", open: [{ title: "Database upgrade", kind: "maintenance", phase: "In progress", at: before(5) }] };
const planned = { id: "vercel", name: "Vercel", page: "https://www.vercel-status.com", state: "ok", planned: [{ title: "Edge upgrade", kind: "maintenance", phase: "Scheduled", at: before(-600) }] };

// ---------- arguments ----------
{
  const none = await run([]);
  assert.deepEqual([none.code, none.out, /^Usage:/.test(none.err)], [2, "", true]);
  const help = await run(["--help"]);
  assert.deepEqual([help.code, help.err, /exits 0, even with --stop/.test(help.out)], [0, "", true]);
  assert.deepEqual([(await run(["check", "--help"])).code, (await run(["--version"])).out], [0, `${JSON.parse(readFileSync(new URL("package.json", import.meta.url))).version}\n`]);
  for (const [args, said] of [
    [["check"], /at least one service/], [["look", "npm"], /no command "look"/], [["--json"], /Name a command/],
    [["check", "npm", "--nope"], /--nope/], [["check", "npm", "-x"], /-x/], [["check", ""], /1 to 80/], [["check", "a".repeat(81)], /1 to 80/],
    [["check", ...Array(51).fill("npm")], /At most 50/], [["why", "npm", "--stop"], /--stop works with check only/], [["check", "npm", "--since", "5m"], /--since works with why only/],
    [["why", "npm", "--since"], /since/], ...["", "5", "0m", "m", "-5m", "8d", "1.5h", "5 m", "30M", "999999m"].map((s) => [["why", "npm", `--since=${s}`], /such as 30m/]),
    ...["feeds.example", "ftp://feeds.example", "javascript:alert(1)", "https://me:hunter2@feeds.example"].map((s) => [["check", "npm", "--from", s], /--from must be/]),
  ]) {
    const r = await run(args);
    assert.deepEqual([r.code, r.out, asked.length], [2, "", 0], args.join(" "));
    assert.match(r.err, said);
    assert.ok(!r.err.includes("hunter2"));
  }
}

// ---------- what is sent, and nothing more ----------
{
  says("check", [npm]);
  await run(["check", "npm", "Google Cloud", "--from", `${FROM}/feeds/`], { STATUSWIRE_FROM: "http://127.0.0.1:9", USER: "canary", GITHUB_REPOSITORY: "canary/repo", GITHUB_RUN_ID: "4242" }); // the flag wins
  assert.deepEqual([asked[0].method, asked[0].url, asked[0].body], ["POST", "/feeds/v1/check", { services: ["npm", "Google Cloud"], ci: false }]);
  assert.match(asked[0].headers["user-agent"], /^statuswire-cli\/\d+\.\d+\.\d+$/);
  assert.ok(!/canary|4242/.test(JSON.stringify(asked)));
  for (const [env, ci] of [[{ CI: "true" }, true], [{ CI: "1" }, true], [{ CI: "false" }, false], [{ CI: "" }, false], [{ TF_BUILD: "True" }, true], [{ CODEBUILD_BUILD_ID: "x" }, true], [{ JENKINS_URL: "http://x" }, true]]) {
    await run(["check", "npm"], env);
    assert.equal(asked[0].body.ci, ci, JSON.stringify(env));
  }
}

// ---------- the window for `why` ----------
{
  says("why", [{ ...npm, incidents: [] }]);
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000 + 5000).toISOString();
  for (const [args, env, minutes, words] of [
    [[], {}, 60, "in the last hour"],
    [["--since", "30m"], {}, 30, "in the last 30 minutes"], [["--since", "1h"], {}, 60, "in the last hour"], [["--since", "2h"], {}, 120, "in the last 2 hours"], [["--since", "7d"], {}, 10080, "in the last 7 days"],
    [[], { CI_PIPELINE_CREATED_AT: ago(20), CI_JOB_STARTED_AT: ago(3) }, 20, "since this pipeline started"], // `why` may be a later job
    [[], { CI_PIPELINE_CREATED_AT: ago(5000), CI_JOB_STARTED_AT: ago(3) }, 3, "since this job started"], // a job run again days later
    [[], { CODEBUILD_START_TIME: String(Date.parse(ago(7))) }, 7, "since this build started"],
    [["--since", "30m"], { CI_JOB_STARTED_AT: ago(3) }, 30, "in the last 30 minutes"], // the flag wins
    [[], { CI_JOB_STARTED_AT: ago(0) }, 1, "since this job started"],
    ...["", "soon", ago(-90)].map((v) => [[], { CI_JOB_STARTED_AT: v }, 60, "in the last hour"]),
    [[], { GITHUB_ACTIONS: "true" }, 60, "in the last hour"], // GitHub gives no start time, so none is claimed
  ]) {
    const r = await run(["why", "npm", ...args], env);
    assert.deepEqual([r.code, asked[0].body.minutes, r.out], [0, minutes, `Incidents ${words} (from 2026-12-23 13:05 UTC): none reported.\n\nNothing reported at that time: npm\n`], JSON.stringify([args, env]));
  }
}

// ---------- check, in words ----------
{
  says("check", [npm, planned, works, unread, stripe]);
  const r = await run(["check", "npm", "vercel", "github", "slack", "stripe"]);
  assert.deepEqual([r.code, r.err], [0, ""]); // it warns, and does not stop
  assert.equal(r.out, `Open incidents: 1 of 5 services. 1 service could not be read.

Incident     Stripe: Elevated API errors
             Status: Investigating, updated 12 minutes ago
             https://status.stripe.com/incidents/x

Unknown      Slack: The status page could not be read
             Reason: The status page answered 503
             https://slack-status.com/

Maintenance  GitHub: Database upgrade
             Status: In progress

Nothing reported: npm, Vercel
`);
  // What is planned is not happening now: it is in the JSON only.
  assert.equal(JSON.parse((await run(["check", "vercel", "--json"])).out).services[1].planned[0].title, "Edge upgrade");
  // --stop: only for an open incident. Not for a page that could not be read, not for maintenance.
  const stop = await run(["check", "stripe", "npm", "--stop"]);
  assert.deepEqual([stop.code, stop.err], [1, "Stopping, because of --stop: Stripe reported an open incident.\n"]);
  says("check", [npm, planned, works, { ...unread, last_known: "incident", open: stripe.open }]);
  const go = await run(["check", "npm", "--stop"]);
  assert.deepEqual([go.code, go.err], [0, ""]);
  assert.match(go.out, /^Open incidents: none reported\. 1 service could not be read\.\n[^]*Unknown {6}Slack: The status page could not be read\. It reported an incident when it was last read\n/);
  // The page's state is what counts, also when no entry says incident. Maintenance is not made out to be the incident.
  for (const [open, also] of [[undefined, ""], [[{ ...stripe.open[0], title: "Work in DC 0", kind: "maintenance" }], "\nMaintenance  Stripe: Work in DC 0\n"]]) {
    says("check", [{ ...stripe, open }]);
    const odd = await run(["check", "stripe", "--stop"]);
    assert.deepEqual([odd.code, odd.out.includes("\nIncident     Stripe: The status page reports an incident\n"), odd.out.includes(also), odd.out.match(/Incident  /g).length], [1, true, true, 1]);
  }
  for (const [minutes, words] of [[0, "just now"], [1, "1 minute ago"], [59, "59 minutes ago"], [60, "1 hour ago"], [2879, "47 hours ago"], [2880, "2 days ago"]]) {
    says("check", [{ ...stripe, open: [{ ...stripe.open[0], updated: before(minutes) }] }]);
    assert.ok((await run(["check", "stripe"])).out.includes(`updated ${words}\n`), words);
  }
}

// ---------- why, in words ----------
{
  const incident = (title, start, end, kind = "incident") => ({ title, kind, phase: "x", start, ...(end && { end }), link: "https://status.example/i" });
  says("why", [
    { ...npm, incidents: [] },
    { ...works, incidents: [incident("Database upgrade", before(30), before(10), "maintenance")] },
    { ...stripe, incidents: [incident("Over", before(40), before(20)), incident("Overnight", before(1000), before(50)), incident("Open", before(15)), incident("Once", before(9), before(9))], incidents_left_out: 3 },
    { ...unread, incidents: [] },
  ]);
  const r = await run(["why", "npm", "github", "stripe", "slack"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, `Incidents in the last hour (from 2026-12-23 13:05 UTC): 1 of 4 services. 1 service could not be read.

Incident     Stripe: Over
             2026-12-23 13:25 to 13:45 UTC
             https://status.example/i

Incident     Stripe: Overnight
             2026-12-22 21:25 to 2026-12-23 13:15 UTC
             https://status.example/i

Incident     Stripe: Open
             Since 2026-12-23 13:50 UTC, still open
             https://status.example/i

Incident     Stripe: Once
             Reported at 2026-12-23 13:56 UTC, the only time given
             https://status.example/i

Incident     Stripe: 3 more, not listed here
             https://status.stripe.com/

Unknown      Slack: The status page could not be read
             Reason: The status page answered 503
             https://slack-status.com/

Maintenance  GitHub: Database upgrade
             2026-12-23 13:35 to 13:55 UTC
             https://status.example/i

Nothing reported at that time: npm
`);
}

// "N more" is named after the entries it follows: here only maintenance was cut off.
{
  const maintenance = { title: "Work", kind: "maintenance", phase: "x", start: before(30), end: before(10) };
  says("why", [{ ...stripe, incidents: [{ ...maintenance, title: "Down", kind: "incident" }, maintenance], incidents_left_out: 2 }]);
  assert.match((await run(["why", "stripe"])).out, /\nMaintenance  Stripe: 2 more, not listed here\n/);
}

// ---------- a name it does not know ----------
{
  reply = () => ({ status: 400, body: { error: "x", unknown: [{ index: 1, did_you_mean: [{ id: "github" }, { id: "gitlab" }] }, { index: 2, did_you_mean: [] }] } });
  const r = await run(["check", "npm", "githb", "zz\x1b[2Jz", "--stop"]);
  assert.deepEqual([r.code, r.out], [2, ""]);
  assert.equal(r.err, 'There is no service "githb" in the catalogue. Did you mean github, gitlab?\nThere is no service "zzz" in the catalogue.\nRun statuswire --help for how to use it.\n');
}

// ---------- statuswire not answering: said plainly, and never exit 1 ----------
{
  const lost = async (args = [], env = {}) => {
    const r = await run(["check", "stripe", "--stop", ...args], env);
    assert.equal(r.code, 0);
    assert.match(r.err, /^statuswire could not be reached \(.+\), so nothing was checked\.\n/);
    return r;
  };
  for (const [answer, why] of [
    [{ status: 500, body: "oops" }, "it answered 500"], [{ status: 503, body: { error: "The reader has not published yet" } }, "it answered 503: The reader has not published yet"],
    [{ status: 429, body: { error: "Too many" } }, "it answered 429: Too many"], [{ status: 404, body: "Not found" }, "it answered 404"], [{ status: 400, body: { error: "minutes" } }, "it answered 400: minutes"],
    [{ body: "<html>" }, "its answer was not JSON"], ...["null", "{}", '{"services":[null]}', '{"services":[{"state":"ok"}],"at":5}'.replace('{"state":"ok"}', "7")].map((body) => [{ body }, "its answer was not one this version understands"]),
  ]) {
    reply = () => answer;
    const r = await lost();
    assert.deepEqual([r.out, r.err], ["", `statuswire could not be reached (${why}), so nothing was checked.\n`]);
  }
  // An answer that makes no sense is the same, wherever that shows, with or without a job summary to write.
  const dir = mkdtempSync(join(tmpdir(), "statuswire-cli-"));
  const summary = join(dir, "summary.md");
  for (const answer of [
    ...[[null], ["x"], [{ index: 0, did_you_mean: "abc" }], [{ index: 0, did_you_mean: [null] }], [{ index: 7 }], [{}], "abc"].map((unknown) => ({ status: 400, body: { unknown } })),
    { status: 500, body: { error: { toString: "x" } } },
    ...[{ ...stripe, name: 5 }, { ...stripe, open: [{ ...stripe.open[0], title: 5 }] }, { ...stripe, open: [null] }, { ...stripe, open: "abc" }, { ...stripe, open: [{ ...stripe.open[0], link: 5 }] }, { ...stripe, state: "degraded" }, { ...npm, state: undefined }].map((s) => ({ body: { v: 1, at: AT, services: [s] } })),
  ]) for (const env of [{}, { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary }]) {
    reply = () => answer;
    const r = await lost([], env);
    assert.deepEqual([r.out, existsSync(summary), /not one this version understands/.test(r.err)], ["", false, true], JSON.stringify(answer));
  }
  rmSync(dir, { recursive: true });
  // A redirect is not followed: the names would go to an address nobody chose.
  let elsewhere = 0;
  const other = createServer((_, res) => (elsewhere++, res.end("{}")));
  await new Promise((ok) => other.listen(0, "127.0.0.1", ok));
  for (const code of [301, 307, 308]) {
    reply = (res) => void res.writeHead(code, { location: `http://127.0.0.1:${other.address().port}/v1/check` }).end();
    assert.match((await lost()).err, /unexpected redirect/);
  }
  assert.equal(elsewhere, 0);
  other.close();
  reply = (res) => void res.destroy();
  await lost();
  assert.match((await lost(["--from", "http://127.0.0.1:9"])).err, /\((ECONNREFUSED|bad port)\)/);
  // Silence: about 10 seconds, then the same.
  reply = () => undefined;
  const began = Date.now();
  assert.match((await lost()).err, /no answer in 10 seconds/);
  assert.ok(Date.now() - began < 13_000);
  // An answer that starts and never ends is the same. On Node 22 this hangs if only fetch's signal ends it.
  reply = (res) => void res.writeHead(200).write('{"v":1,');
  assert.match((await lost()).err, /no answer in 10 seconds/);
  // --json still prints JSON, and in Actions the run shows it.
  reply = () => ({ status: 500, body: "" });
  const r = await lost(["--json"], { GITHUB_ACTIONS: "true" });
  assert.match(JSON.parse(r.out).error, /could not be reached/);
  assert.match(r.err, /\n::warning title=statuswire::statuswire could not be reached \(it answered 500\), so nothing was checked\.\n$/);
}

// ---------- hostile text, in all three outputs ----------
{
  const ESC = "\x1b", BIDI = "\u202e";
  const nasty = [
    `${ESC}[31mred${ESC}[0m ${ESC}]8;;https://evil.example${ESC}\\click${ESC}]8;;${ESC}\\ \x9b2J\x07\x00${BIDI}txt`,
    "::add-mask::x", "\n::set-output name=a::b", "a\r\n  ::stop-commands::t\u2028::error::y\u0085::error::z", "##[add-path]/tmp/evil", "###[error]x ##vso[task.setvariable variable=a]b",
    "100% %0A::error::x", "](https://evil.example) <img src=x onerror=alert(1)> `code` **b** | @someone a@b.co :smile: #1 GH-1 &lt;b&gt; <!--",
  ];
  const links = ["javascript:alert(1)", "data:text/html,x", `https://ok.example/a${ESC}[31m b>c)d?q=\\](x)<y>`, "file:///etc/passwd", "not a link"];
  const open = nasty.flatMap((title, i) => ({ title, kind: "incident", phase: title, at: before(5), updated: before(5), link: links[i % links.length] }));
  const dir = mkdtempSync(join(tmpdir(), "statuswire-cli-"));
  const summary = join(dir, "summary.md");
  const env = { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary };
  const plain = (s) => assert.ok(!/[\0-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e]/.test(s), JSON.stringify(s));
  // What the runner would take for a command: a line that starts with ::, or ##[ anywhere in one.
  const commands = (s) => s.split(/\r\n|\r|\n/).filter((l) => /^\s*::/.test(l) || /##(vso)?\[/.test(l));
  const asCheck = [{ id: "x", name: nasty[1], page: links[0], state: "incident", open, planned: open }, { id: "y", name: nasty[2], page: links[3], state: "unknown", reason: nasty[3] }];
  const asWhy = [{ id: "x", name: nasty[1], page: links[0], state: "ok", incidents: open.map((o) => ({ ...o, start: o.at, end: before(1) })) }, asCheck[1]].map((s) => ({ incidents: [], ...s }));
  for (const [command, services] of [["check", asCheck], ["why", asWhy]]) {
    says(command, services);
    for (const flags of [[], ["--json"]]) {
      rmSync(summary, { force: true });
      const r = await run([command, "x", "y", ...flags], env);
      assert.equal(r.code, 0);
      plain(r.out);
      plain(r.err);
      assert.deepEqual(commands(r.out), []);
      // One command only, ours, on one line, with every % escaped: 100% stays text and %0A does not become a new line.
      assert.equal(commands(r.err).length, 1);
      assert.ok(r.err.startsWith("::warning title=statuswire::") && r.err.includes("100%25 %250A::error::x"));
      assert.ok(!/javascript:|data:text|file:/.test(r.out + r.err));
      if (flags.length) assert.equal(JSON.parse(r.out).services.length, 2);

      // The summary: no tag, link, code, comment or mention that is not ours. Every line is one of ours.
      const text = readFileSync(summary, "utf8");
      plain(text);
      // GitHub looks for these after the escapes are gone, so each has an empty comment behind it as well.
      assert.ok(!/\\[@:#-](?!<!-- -->)/.test(text));
      const bare = text.replace(/<!-- -->/g, "").replace(/\\[!-/:-@[-`{-~]/g, ""); // without what is escaped
      assert.ok(!/<(?!https?:)|`|&|@|\|/.test(bare), bare);
      assert.deepEqual([...bare.matchAll(/\]\(<([^>]*)>\)/g)].map((m) => new URL(m[1]).hostname).filter((h) => h !== "ok.example"), []);
      for (const l of text.split("\n")) assert.match(l, /^($|### statuswire (check|why)$|- \*\*(Incident|Unknown|Maintenance)\*\* |Open incidents|Incidents in |Nothing reported)/);
    }
  }

  // Text where a time belongs is not printed: the whole answer is one this version does not understand.
  says("why", [{ ...npm, incidents: [{ ...open[0], start: nasty[2], end: before(1) }] }]);
  for (const flags of [[], ["--json"]]) {
    const r = await run(["why", "npm", ...flags]);
    assert.deepEqual([r.code, r.out.includes("set-output"), /not one this version understands/.test(r.err)], [0, false, true]);
  }

  // With nothing to warn about there is no warning, and the summary still says what was asked.
  rmSync(summary);
  says("check", [npm]);
  const calm = await run(["check", "npm"], env);
  assert.deepEqual([calm.err, readFileSync(summary, "utf8")], ["", "\n### statuswire check\n\nOpen incidents\\:<!-- --> none reported\\.\n\nNothing reported\\:<!-- --> npm\n"]);
  // Outside Actions neither is written; a summary that cannot be written costs only itself.
  says("check", [stripe]);
  assert.equal((await run(["check", "stripe"])).err, "");
  const full = await run(["check", "stripe"], { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: dir });
  assert.deepEqual([full.code, /The job summary could not be written/.test(full.err)], [0, true]);
  rmSync(dir, { recursive: true });
  // Colour is for a terminal: none in a pipe, as here.
  assert.ok(!(await run(["check", "stripe"])).out.includes(ESC));
  // On one (made out to be one here) there is, unless NO_COLOR has a value.
  const terminal = ["--import", "data:text/javascript,process.stdout.isTTY=true"];
  for (const [env, colour] of [[{}, true], [{ NO_COLOR: "" }, true], [{ NO_COLOR: "1" }, false]]) assert.equal((await run(["check", "stripe"], env, terminal)).out.includes(`${ESC}[31mIncident`), colour, JSON.stringify(env));
}

server.closeAllConnections();
server.close();
console.log("statuswire command: all checks passed");
