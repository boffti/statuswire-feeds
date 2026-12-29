<p align="center">
  <a href="https://statuswire.foo"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/statuswire-stacked-dark.svg"><img src="docs/images/statuswire-stacked-light.svg" height="112" alt="statuswire"></picture></a>
</p>

<h3 align="center">The feed service behind the wall</h3>

<p align="center">Reads every vendor's status page and publishes them all in one shape. Open data, no key.</p>

<p align="center">
  <a href="https://github.com/boffti/statuswire">The wall</a> ·
  <a href="docs/api.md"><b>Use the data</b></a> ·
  <a href="#run-your-own">Run your own</a> ·
  <a href="#docs">Docs</a> ·
  <a href="TRUST.md">Trust</a>
</p>

<p align="center">
  <a href="https://feeds.statuswire.foo/v1/vendors.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Ffeeds.statuswire.foo%2Fv1%2Fvendors.json&query=%24.vendors.length&label=status%20pages&style=flat-square&labelColor=171717&color=52525b" alt="Number of status pages in the catalogue"></a>
  <a href="https://feeds.statuswire.foo/v1/health.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Ffeeds.statuswire.foo%2Fv1%2Fhealth.json&query=%24.totals.working&label=read%20right%20now&style=flat-square&labelColor=171717&color=16a34a" alt="Number of status pages being read right now"></a>
  <a href="https://github.com/boffti/statuswire-feeds/actions/workflows/ci.yml"><img src="https://github.com/boffti/statuswire-feeds/actions/workflows/ci.yml/badge.svg" alt="Checks on the main branch"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-52525b?style=flat-square&labelColor=171717" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/statuswire"><img src="https://img.shields.io/npm/v/statuswire?label=npm&logo=npm&logoColor=white&style=flat-square&labelColor=171717&color=cb3837" alt="The statuswire command on npm"></a>
  <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-server-52525b?logo=modelcontextprotocol&logoColor=white&style=flat-square&labelColor=171717" alt="A remote MCP server for AI assistants"></a>
  <a href="https://claude.ai/plugins/id/7eea8ed1-8491-4851-bdeb-684f65c70388%40anthropic-plugin-directory?via=directory"><img src="https://img.shields.io/badge/Claude-plugin-ae5630?logo=claude&logoColor=white&style=flat-square&labelColor=171717" alt="The statuswire plugin in Claude&#39;s directory"></a>
  <a href="https://github.com/boffti/statuswire-action"><img src="https://img.shields.io/github/v/release/boffti/statuswire-action?label=GitHub%20Action&logo=githubactions&logoColor=white&style=flat-square&labelColor=171717&color=2088ff" alt="Latest release of the GitHub Action"></a>
  <a href="docs/run-your-own.md"><img src="https://img.shields.io/badge/Docker-ghcr.io-2496ed?logo=docker&logoColor=white&style=flat-square&labelColor=171717" alt="Docker images on ghcr.io"></a>
</p>

<p align="center">
  <picture><source media="(min-width: 1012px) and (prefers-color-scheme: dark)" srcset="docs/images/cover-dark.webp"><source media="(max-width: 1011px) and (prefers-color-scheme: dark)" srcset="docs/images/cover-phone-dark.webp"><source media="(max-width: 1011px)" srcset="docs/images/cover-phone-light.webp"><img src="docs/images/cover-light.webp" width="100%" alt="Status pages in, one shape out: RSS, Atom and several JSON formats all become entries of one shape in current.json, each with a state"></picture>
</p>

Every tool that wants status data solves the same problem again. statuswire-feeds solves it once, in the open: a small adapter for each format, a reader that runs them on a timer, and plain files anyone can use.

## Live right now

<p align="center">
  <a href="https://www.githubstatus.com"><img src="https://feeds.statuswire.foo/v1/badge/github.svg" height="24" alt="GitHub status"></a>
  <a href="https://status.openai.com"><img src="https://feeds.statuswire.foo/v1/badge/openai.svg" height="24" alt="OpenAI status"></a>
  <a href="https://status.claude.com"><img src="https://feeds.statuswire.foo/v1/badge/anthropic.svg" height="24" alt="Claude status"></a>
  <a href="https://www.cloudflarestatus.com"><img src="https://feeds.statuswire.foo/v1/badge/cloudflare.svg" height="24" alt="Cloudflare status"></a>
  <a href="https://status.cloud.google.com"><img src="https://feeds.statuswire.foo/v1/badge/gcp.svg" height="24" alt="Google Cloud status"></a>
  <a href="https://slack-status.com"><img src="https://feeds.statuswire.foo/v1/badge/slack.svg" height="24" alt="Slack status"></a>
  <a href="https://status.stripe.com"><img src="https://feeds.statuswire.foo/v1/badge/stripe.svg" height="24" alt="Stripe status"></a>
  <a href="https://www.vercel-status.com"><img src="https://feeds.statuswire.foo/v1/badge/vercel.svg" height="24" alt="Vercel status"></a>
</p>

Put one in your own README, with any id from [`/v1/vendors.json`](https://feeds.statuswire.foo/v1/vendors.json):

```markdown
[![GitHub status](https://feeds.statuswire.foo/v1/badge/github.svg)](https://www.githubstatus.com)
```

## Use the data

There is no key and no sign-up, and any website may read it.

```bash
curl -s https://feeds.statuswire.foo/v1/current.json | jq .vendors.github
```

```json
{
  "state": "ok",
  "last": {
    "title": "Missing Code Scanning/Quality runs on some PRs",
    "link": "https://www.githubstatus.com/incidents/m2td10j57zfm",
    "kind": "incident",
    "phase": "Resolved",
    "at": "2026-12-22T16:43:00.000Z"
  }
}
```

| Address | What it holds |
| --- | --- |
| `/v1/current.json` | Every vendor's state right now, in one file |
| `/v1/vendors.json` | The catalogue: name, category, status page |
| `/v1/vendors/<id>.json` | One vendor's last 30 days, with every update |
| `/v1/health.json` | How well each status page is being read |
| `/v1/graph.json` | Which vendors list which others as a provider |
| `/v1/badge/<id>.svg` | A live badge |
| `/v1/logo/<id>` | The vendor's logo |
| `/v1/your-app.svg` | A moving picture of an app and the services it uses, live |
| `/v1/check`, `/v1/why` | What the [command](#ask-from-a-terminal-or-ci) asks: a few services now, or since a build started |
| `/mcp` | The same data, for AI assistants |

The `v1` is a promise: fields may be added, but none will be removed or change meaning. [The published files](docs/api.md) has every field, option and limit.

## Ask from a terminal or CI

```bash
npx statuswire check stripe github npm   # what they report right now
npx statuswire why stripe github npm     # after a failed build: which had an incident since it started
```

It warns and exits 0; `check --stop` exits 1 when a listed service has an open incident. If statuswire cannot be reached, it says so and exits 0. `why` only knows what a vendor published on its status page. [The command](cli/README.md) has a CI example, the flags and what it sends. It is [on npm](https://www.npmjs.com/package/statuswire).

In GitHub Actions, [statuswire-action](https://github.com/boffti/statuswire-action) is the same command as one step, and it checks again by itself if the job fails.

## Ask from an AI assistant

**In Claude,** [get the plugin](https://claude.ai/plugins/id/7eea8ed1-8491-4851-bdeb-684f65c70388%40anthropic-plugin-directory?via=directory). It adds this server and two skills: one starts from a failure, the other from the services your project uses. [statuswire-plugin](https://github.com/matangilabs/statuswire-plugin) has the details.

**In Claude Code, the server alone:**

```bash
claude mcp add --transport http statuswire https://feeds.statuswire.foo/mcp
```

Then ask "is it us, or is GitHub down?". **In any other MCP app,** add a remote server with the same address and no authentication. [The MCP server](docs/mcp.md) describes its four tools: find a vendor, one vendor's status, every current problem, and one vendor's history.

## How it works

A pass starts every minute. It reads the vendors with an open incident first, then the quiet ones that are due, up to 250 at a time. A quiet vendor is due every 4 minutes, and waits a little longer when more are due than one pass reads. History is written only when something changes. A status page that could not be read is marked so, and is never shown as "all clear". [More on the reader](docs/how-it-works.md).

## Write an adapter

An adapter is one pure function: the vendor's raw answer in, a list of incidents out. It makes no request of its own. A vendor with an ordinary RSS or Atom feed needs none.

1. Save one real answer from the vendor in `lib/samples/`.
2. Write the function in [`lib/adapters.ts`](lib/adapters.ts).
3. Check it against the sample with `pnpm check`.

[Write an adapter](docs/adapters.md) walks through a real one.

## Run your own

Most people want it with the wall. That is [two commands](https://github.com/boffti/statuswire#quick-start), and the wall's guide covers alerts, backups and updates.

For the feed service alone, you need Docker:

```bash
docker run -d --name statuswire-feeds --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v statuswire-feeds:/data \
  ghcr.io/boffti/statuswire-feeds:0
```

After about a minute, open http://127.0.0.1:8787/v1/current.json. It fills up over the first few minutes.

[Run your own](docs/run-your-own.md) also covers settings, Cloudflare, plain Node and what it can cost.

## Trust

- **Reads** public status pages in the vendor list, says who it is, and stops at any check for people.
- **Stores** what those pages said, any alerts people set up, and, only where the copy's owner turned it on, daily totals of which MCP tools are called and how the command is used. The hosted copy keeps them. Reading the data needs no account, and no log line names who asked. Your own copy counts nothing unless you turn it on.
- **Sends** requests to the status pages it reads, and alerts to webhook addresses people add, which are kept encrypted. Add to Slack and Add to Discord also contact Slack or Discord. A copy without an `ALERTS_KEY` sends no alerts.

[TRUST.md](TRUST.md) lists all of it. If you run a status page and want it read differently, or not at all, [open an issue](https://github.com/boffti/statuswire-feeds/issues/new/choose).

## Docs

| | |
| --- | --- |
| **Use it** | [The published files](docs/api.md) · [The command](cli/README.md) · [MCP server](docs/mcp.md) · [Webhook alerts](docs/alerts.md) · [statuswire.yaml](docs/statuswire-yaml.md) |
| **Run it** | [Run your own](docs/run-your-own.md) · [How the hosted copy is deployed](docs/deploy.md) |
| **Add to it** | [Write an adapter](docs/adapters.md) · [Logos, profiles and the dependency map](docs/catalogue-data.md) · [How it works](docs/how-it-works.md) |
| **Check it** | [Trust](TRUST.md) · [Security](SECURITY.md) |

## The rest of statuswire

| | |
| --- | --- |
| [**statuswire**](https://github.com/boffti/statuswire) | The wall: every service's status page on one screen |
| [**statuswire-action**](https://github.com/boffti/statuswire-action) | The step for GitHub Actions |
| [**statuswire-plugin**](https://github.com/matangilabs/statuswire-plugin) | The plugin for Claude |

## Contributing

The most useful contribution is [an adapter for a vendor](CONTRIBUTING.md#add-a-vendor) that is missing or broken. [CONTRIBUTING.md](CONTRIBUTING.md) says how to run the checks and stay within the reading rules.

## License

[MIT](LICENSE) covers this project's code. Code copied from other projects keeps its own license: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The license does not cover vendor names, logos, or the vendors' own text quoted in this repo (in `profiles/`, `lib/samples/` and the files built from them). Those belong to their owners. statuswire is not affiliated with any of them, and showing a name, logo or quote does not mean its owner endorses statuswire. If one is yours and you want it changed or removed, [open an issue](https://github.com/boffti/statuswire-feeds/issues/new/choose).
