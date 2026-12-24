#!/usr/bin/env node
// statuswire: asks a statuswire feed service what other services' status pages report. One file, no dependencies.
// It sends the service names, the time window and whether it runs in CI (cli/README.md, "What it sends"), and nothing else.
//
// Titles, phases, reasons and links are written by third parties. They are made safe once, when the answer arrives
// (`clean`, `http`), and escaped again for GitHub's workflow commands (`data`) and for Markdown (`md`). No line this
// prints begins with one of them: a line that begins with :: is a command to a GitHub runner.
import { appendFileSync, readFileSync } from "node:fs";
import { parseArgs, stripVTControlCharacters } from "node:util";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));
const env = process.env;
const HOSTED = "https://feeds.statuswire.foo";
const MAX_SERVICES = 50;
const MAX_MINUTES = 7 * 24 * 60; // the most history the server answers for
const TIMEOUT = 10_000;

const HELP = `Usage:
  statuswire check <service...> [--stop]
  statuswire why <service...> [--since 30m]

check  What these services' status pages report right now.
why    After a failed build: which of them had an incident since it started,
       including incidents that are over by now.

Options:
  --stop            check only: exit 1 if a listed service has an open incident.
                    Maintenance, and a page that could not be read, do not stop.
  --since <time>    why only: how far back to look, such as 30m, 2h or 1d (at most 7d).
                    Without it: since the build started, where the CI says when
                    (GitLab, AWS CodeBuild), otherwise the last hour.
  --json            Print the answer as JSON.
  --from <address>  Ask your own copy of statuswire. STATUSWIRE_FROM does the same.
  --help            Print this text.
  --version         Print the version.

A service is a catalogue id or name, such as github or "Google Cloud".

Exit codes: 0 normally, 1 only with --stop, 2 for a usage error or an unknown service.
If statuswire itself cannot be reached, it says so and exits 0, even with --stop,
so an outage of statuswire never stops your build.

It repeats what each status page says. It does not test the services.`;

const actions = env.GITHUB_ACTIONS === "true";
const colour = process.stdout.isTTY && !env.NO_COLOR;
const paint = (code, s) => (colour ? `\x1b[${code}m${s}\x1b[0m` : s);

// Text from elsewhere, on one line: no escape sequences, control characters or invisible formatting (direction marks
// among them). "##[" anywhere in a line is GitHub's older command form, and "##vso[" is Azure Pipelines'.
const clean = (s) => stripVTControlCharacters(String(s ?? "")).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu, " ").replace(/#(?=#)/g, "# ").trim();
const http = (s) => (URL.canParse(s) && /^https?:$/.test(new URL(s).protocol) ? new URL(s).href : undefined);
// Every string in the answer, whatever its shape. A link that is not http or https is left out.
const safe = (v, key) =>
  Array.isArray(v) ? v.map((x) => safe(x)) :
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), safe(x, k)])) :
  typeof v !== "string" ? v :
  key === "link" || key === "page" ? http(v) : clean(v);
// As GitHub's own toolkit escapes a workflow command's message (actions/toolkit, packages/core/src/command.ts).
const data = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
// Every ASCII punctuation mark may be escaped in Markdown, so none of them can start a link or a tag. GitHub looks for
// @names, emails, :emoji: and #1 or GH-1 after the escapes are gone, so an empty comment splits those (read in the answers
// of its Markdown API, 2026-12-23). It does not show, and is not copied with the text.
const md = (s) => s.replace(/[!-/:-@[-`{-~]/g, "\\$&").replace(/\\[@:#-]/g, "$&<!-- -->");
const mdLink = (text, url) => (url ? `[${md(text)}](<${url.replace(/[<>\\]/g, encodeURIComponent)}>)` : md(text));

function usage(message) {
  console.error(`${message}\nRun statuswire --help for how to use it.`);
  process.exitCode = 2;
}

// ---------- the question ----------

function read(argv) {
  const { values, positionals: [command, ...services] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { stop: { type: "boolean" }, json: { type: "boolean" }, since: { type: "string" }, from: { type: "string" }, help: { type: "boolean" }, version: { type: "boolean" } },
  });
  if (values.help || values.version || !argv.length) return { ...values, help: values.help || !argv.length };
  if (command !== "check" && command !== "why") throw new Error(command ? `There is no command "${clean(command)}". The commands are check and why.` : "Name a command: check or why.");
  if (!services.length) throw new Error(`Name at least one service, such as: statuswire ${command} github npm`);
  if (services.length > MAX_SERVICES) throw new Error(`At most ${MAX_SERVICES} services at a time.`);
  if (services.some((s) => !s || s.length > 80)) throw new Error("A service name has 1 to 80 characters.");
  if (values.stop && command !== "check") throw new Error("--stop works with check only.");
  if (values.since !== undefined && command !== "why") throw new Error("--since works with why only.");
  const from = (values.from ?? (env.STATUSWIRE_FROM || HOSTED)).replace(/\/+$/, "");
  if (!http(from) || new URL(from).username || new URL(from).password) throw new Error("--from must be an http or https address, with no user name or password.");
  return { ...values, command, services, from, ...(command === "why" && window(values.since)) };
}

// How far back `why` looks, in minutes, and the words for it.
function window(since) {
  if (since !== undefined) {
    const [, n, unit] = /^(\d{1,5})(m|h|d)$/.exec(since) ?? [];
    const minutes = n * { m: 1, h: 60, d: 1440 }[unit];
    if (!(minutes >= 1 && minutes <= MAX_MINUTES)) throw new Error("--since takes a number and m, h or d, such as 30m, 2h or 1d. The most is 7d.");
    return { minutes, words: `in the last ${count(+n, { m: "minute", h: "hour", d: "day" }[unit])}` };
  }
  // The start times that CI systems document. The whole pipeline comes first: `why` is often a job of its own that runs
  // after the one that failed. One that started over a day ago (a job run again later) says little, so the job's own
  // start is next.
  // GitLab: https://docs.gitlab.com/ci/variables/predefined_variables/ . CodeBuild (milliseconds since 1970):
  // https://docs.aws.amazon.com/codebuild/latest/userguide/build-env-ref-env-vars.html . Both read 2026-12-23. GitHub
  // Actions, Azure Pipelines and Buildkite list no start time among their variables.
  for (const [what, at] of [["pipeline", Date.parse(env.CI_PIPELINE_CREATED_AT)], ["job", Date.parse(env.CI_JOB_STARTED_AT)], ["build", Number(env.CODEBUILD_START_TIME)]]) {
    const minutes = Math.ceil((Date.now() - at) / 60_000);
    if (minutes >= 0 && minutes <= 1440) return { minutes: Math.max(minutes, 1), words: `since this ${what} started` };
  }
  return { minutes: 60, words: "in the last hour" };
}

// ---------- the answer, in words ----------

const count = (n, thing) => `${n === 1 && thing !== "service" ? "" : `${n} `}${thing}${n === 1 ? "" : "s"}`;
function ago(at, now) {
  const minutes = Math.floor((Date.parse(now) - Date.parse(at)) / 60_000);
  if (!(minutes >= 0)) return undefined;
  if (minutes < 1) return "just now";
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 2880 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
const time = (iso) => new Date(iso).toISOString().slice(0, 16).replace("T", " "); // throws on what is not a time, so text cannot come in as one
// One time only (some status pages give no more) is said as that, not as a span of no length.
const span = ({ start, end }) =>
  !end ? `Since ${time(start)} UTC, still open` :
  time(start) === time(end) ? `Reported at ${time(end)} UTC, the only time given` :
  `${time(start)} to ${time(start).slice(0, 10) === time(end).slice(0, 10) ? time(end).slice(11) : time(end)} UTC`;

// The answer as entries: a label, a service, what it reports, a line of detail and a link. Problems first.
function entries(command, answer) {
  const rank = ["Incident", "Unknown", "Maintenance"];
  const list = answer.services.flatMap((s) => {
    const entry = (label, e, detail) => ({ label, name: s.name, title: e.title, detail, link: e.link });
    const unread = { label: "Unknown", name: s.name, title: "The status page could not be read", detail: `Reason: ${s.reason}`, link: s.page };
    if (command === "why") {
      const out = s.incidents.map((i) => entry(i.kind === "incident" ? "Incident" : "Maintenance", i, span(i)));
      if (s.incidents_left_out) out.push({ label: out.at(-1).label, name: s.name, title: `${s.incidents_left_out} more, not listed here`, link: s.page });
      return s.state === "unknown" ? [...out, unread] : out;
    }
    if (s.state === "unknown") return [s.last_known === "incident" ? { ...unread, title: `${unread.title}. It reported an incident when it was last read` } : unread];
    const open = (s.open ?? []).map((e) => {
      const updated = e.updated && ago(e.updated, answer.at);
      return entry(s.state === "incident" && e.kind !== "maintenance" ? "Incident" : "Maintenance", e, [e.phase && `Status: ${e.phase}`, updated && `${e.phase ? "updated" : "Updated"} ${updated}`].filter(Boolean).join(", "));
    });
    // The page's state is what counts. The answer lists only its newest entries, so the incident may not be among them.
    if (s.state === "incident" && !open.some((e) => e.label === "Incident")) open.push({ label: "Incident", name: s.name, title: "The status page reports an incident", link: s.page });
    if (s.state === "maintenance" && !open.length) open.push({ label: "Maintenance", name: s.name, title: "The status page reports maintenance", link: s.page });
    return open; // what is planned is not happening now: it is only in --json
  });
  return list.sort((a, b) => rank.indexOf(a.label) - rank.indexOf(b.label));
}

function report({ command, words }, answer) {
  // A state this version does not know must not read as "nothing reported".
  if (!answer.services.every((s) => s.name && ["ok", "incident", "maintenance", "unknown"].includes(s.state))) throw new Error("not a state");
  const list = entries(command, answer);
  const names = (label) => new Set(list.filter((e) => e.label === label).map((e) => e.name));
  const total = answer.services.length, bad = names("Incident"), unread = names("Unknown").size;
  const when = command === "check" ? "Open incidents" : `Incidents ${words} (from ${time(answer.from)} UTC)`;
  const head = `${when}: ${bad.size ? `${bad.size} of ${count(total, "service")}` : "none reported"}.${unread ? ` ${count(unread, "service")} could not be read.` : ""}`;
  const quiet = answer.services.map((s) => s.name).filter((name) => !list.some((e) => e.name === name));
  const rest = quiet.length ? `Nothing reported${command === "why" ? " at that time" : ""}: ${quiet.join(", ")}` : "";
  // Everything that is written is made here, so that an answer that makes no sense throws before any of it is out.
  const problems = list.filter((e) => e.label === "Incident");
  const rows = list.map((e) => `- **${e.label}** ${md(e.name)}: ${mdLink(e.title, e.link)}${e.detail ? `. ${md(e.detail)}` : ""}`);
  return {
    bad,
    text: text(list, head, rest),
    warning: problems.length && [head, ...problems.map((e) => `${e.name}: ${e.title}${e.link ? ` ${e.link}` : ""}`)].join("\n"),
    summary: `\n### statuswire ${command}\n\n${[md(head), rows.join("\n"), md(rest)].filter(Boolean).join("\n\n")}\n`,
  };
}

const COLOURS = { Incident: 31, Unknown: 33, Maintenance: 34 };
function text(list, head, rest) {
  const lines = [paint(1, head)];
  for (const e of list) {
    lines.push("", `${paint(COLOURS[e.label], e.label.padEnd(12))} ${e.name}: ${e.title}`);
    for (const more of [e.detail, e.link]) if (more) lines.push(`${" ".repeat(13)}${more}`);
  }
  if (rest) lines.push("", rest);
  return lines.join("\n");
}

// In GitHub Actions: one warning on the run when there is an incident, and a short section in the job's summary.
// The warning goes to standard error, which the runner reads as well, so that --json stays JSON.
const warn = (message) => actions && console.error(`::warning title=statuswire::${data(message)}`);
function github({ warning, summary }) {
  if (warning) warn(warning);
  if (!env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  } catch (e) {
    console.error(`The job summary could not be written: ${e.message}`);
  }
}

// ---------- asking ----------

// statuswire not answering is never the build's problem: say so and exit 0.
function unreachable(asked, why) {
  const message = `statuswire could not be reached (${clean(why)}), so nothing was checked.`;
  console.error(message);
  warn(message);
  if (asked.json) console.log(JSON.stringify({ error: message }, null, 2));
}

async function main() {
  let asked;
  try {
    asked = read(process.argv.slice(2));
  } catch (e) {
    return usage(clean(e.message));
  }
  if (asked.help) {
    if (process.argv.length > 2) return console.log(HELP);
    console.error(HELP);
    process.exitCode = 2;
    return;
  }
  if (asked.version) return console.log(version);

  // What CI systems set: CI (GitHub, GitLab, CircleCI, Buildkite, Bitbucket and others), and those that do not set it.
  const ci = (!!env.CI && env.CI !== "false" && env.CI !== "0") || !!(env.TF_BUILD || env.CODEBUILD_BUILD_ID || env.JENKINS_URL);
  let status, answer, said, reader, late = false;
  // One clock for the whole answer. It ends the reading itself, because the signal alone may not: on Node 22, with
  // `redirect: "error"`, a garbage collection loses it, and an answer that stalls half way then hangs for good.
  const stop = new AbortController();
  const timer = setTimeout(() => {
    late = true;
    stop.abort();
    reader?.cancel().catch(() => {});
  }, TIMEOUT);
  try {
    const res = await fetch(`${asked.from}/v1/${asked.command}`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": `statuswire-cli/${version}` },
      body: JSON.stringify({ services: asked.services, minutes: asked.minutes, ci }),
      signal: stop.signal,
      redirect: "error", // the services named go to the address asked, and to no other
    });
    status = res.status;
    reader = res.body?.getReader();
    const parts = [];
    for (let part; reader && !(part = await reader.read()).done; ) parts.push(part.value);
    if (late) throw new Error("late");
    try {
      answer = safe(JSON.parse(Buffer.concat(parts).toString()));
    } catch (e) {
      if (res.ok) throw e;
    }
  } catch (e) {
    return unreachable(asked, late ? `no answer in ${TIMEOUT / 1000} seconds` : status ? "its answer was not JSON" : (e.cause?.code ?? e.cause?.message ?? e.message));
  } finally {
    clearTimeout(timer);
  }
  try {
    if (status === 400 && answer?.unknown?.length) {
      const lines = answer.unknown.map(({ index, did_you_mean: near }) => {
        if (!(index in asked.services)) throw new Error("not a name that was asked");
        return `There is no service "${clean(asked.services[index])}" in the catalogue.${near?.length ? ` Did you mean ${near.map((v) => v.id).join(", ")}?` : ""}`;
      });
      return usage(lines.join("\n"));
    }
    if (status !== 200) return unreachable(asked, `it answered ${status}${answer?.error ? `: ${answer.error}` : ""}`);
    said = report(asked, answer);
  } catch {
    return unreachable(asked, "its answer was not one this version understands");
  }
  if (asked.json) console.log(JSON.stringify(answer, null, 2));
  else console.log(said.text);
  github(said);
  if (asked.stop && said.bad.size) {
    console.error(`Stopping, because of --stop: ${[...said.bad].join(", ")} reported an open incident.`);
    process.exitCode = 1;
  }
}

await main();
