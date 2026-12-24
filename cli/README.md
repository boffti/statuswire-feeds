# statuswire

Is it your build, or is it GitHub? This command asks what the services you depend on say on their own status pages, right now or since a build started.

```bash
npx statuswire check stripe github npm
npx statuswire why stripe github npm
```

It needs Node.js 22 or newer and installs nothing else. There is no key and no sign-up.

## check

What the services report right now.

```
Open incidents: 1 of 4 services. 1 service could not be read.

Incident     Stripe: Elevated API errors
             Status: Investigating, updated 12 minutes ago
             https://status.stripe.com/incidents/x

Unknown      npm: The status page could not be read
             Reason: The status page answered 503
             https://status.npmjs.org/

Maintenance  GitHub: Database upgrade
             Status: In progress, updated 5 minutes ago
             https://www.githubstatus.com/incidents/y

Nothing reported: Vercel
```

It exits 0, so it warns without stopping anything. With `--stop` it exits 1 when a listed service has an open incident. The page's overall state decides that, for `--stop` too: a service whose page reports an incident counts as having one, even when the entries listed under it are only maintenance. Maintenance does not stop, and neither does a page that could not be read. Maintenance that is announced but has not begun is only in `--json`.

## why

For after a failed build: which of the services had an incident or maintenance since the build started, including any that is over by now.

```
Incidents in the last hour (from 2026-12-23 13:05 UTC): 1 of 3 services.

Incident     Stripe: Elevated API errors
             2026-12-23 13:12 to 13:40 UTC
             https://status.stripe.com/incidents/x

Nothing reported at that time: GitHub, npm
```

It looks back to when the pipeline or job started, where the CI says when that was (GitLab CI and AWS CodeBuild do), and otherwise over the last hour. GitHub Actions gives no start time, so there `--since` sets it.

`why` only knows what a vendor published on its status page. A problem a vendor never posted, or posted later, is not in it. An incident at the same time as your build is not proof that it broke the build.

## In CI

```yaml
# GitHub Actions
steps:
  - run: npx --yes statuswire check github npm --stop # leave --stop out to only warn
  - run: npm ci && npm test
  - if: failure()
    run: npx --yes statuswire why github npm --since 30m
```

In GitHub Actions an open incident also becomes a warning on the run, and each command adds a short section to the job summary.

If statuswire itself cannot be reached within 10 seconds, or answers with an error, the command says so on standard error and exits 0, even with `--stop`. An outage of statuswire never stops your build.

`npx` itself gets the command from the npm registry, so a build that must not depend on npm should add `|| true` to a line that only warns, or have the package installed beforehand, as a dev dependency or in the CI image (`npx` then uses that copy). Do not add `|| true` to a line with `--stop`: it would hide its exit 1 as well.

## Options

| Option | Effect |
| --- | --- |
| `--stop` | `check` only: exit 1 if a listed service has an open incident |
| `--since <time>` | `why` only: how far back to look, such as `30m`, `2h` or `1d`, at most `7d` |
| `--json` | Print the answer as JSON, [as the service gives it](https://github.com/boffti/statuswire-feeds/blob/main/docs/api.md#asking-about-a-few-services). When statuswire cannot be reached it is `{ "error": "..." }` |
| `--from <address>` | Ask your own copy of statuswire. The `STATUSWIRE_FROM` environment variable does the same. For a wall at `https://status.example.com` it is `https://status.example.com/feeds` |
| `--help`, `--version` | Print the help or the version |

Name up to 50 services, by id or by name (`"Google Cloud"`). The ids are in the [catalogue](https://feeds.statuswire.foo/v1/vendors.json). A name it does not know is an error with the closest ids, and exits 2, as any wrong use does.

Colour is used only in a terminal, and not when `NO_COLOR` is set.

## What it sends

One request to `feeds.statuswire.foo`, or to the copy you name, holding:

- the services you named
- how many minutes to look back, for `why`
- whether it runs in CI, yes or no
- the command's version, as its user agent

Like any server, that copy sees the IP address the request comes from. It uses it for a rate limit and does not store it. The command reads a few environment variables to know that it runs in CI, when the build started and where the job summary goes. It sends no repository name, run id, or other variable.

The hosted copy keeps daily totals: how often each command ran, in CI or not and from which country, and separately how often each service was named. One address is counted at most about 10 times a minute, so the totals are a minimum. It does not store who asked, or which country asked about which service. Your own copy counts nothing unless you turn it on. [TRUST.md](https://github.com/boffti/statuswire-feeds/blob/main/TRUST.md) has the details.

## License

[MIT](https://github.com/boffti/statuswire-feeds/blob/main/LICENSE). statuswire is not affiliated with the services it names.
