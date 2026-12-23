# statuswire.yaml

One file that describes a firm's whole wall: the services it depends on, the parts of them it uses, the order it wants them in, and who hears about trouble. Keep it in your own repository, next to the code that depends on those services.

**The file is only checked.** `pnpm wall:check` tells you whether it is valid. It does not set up a wall or send alerts, and neither the dashboard nor the feed service reads it.

Agents writing one for a project: read [AGENTS.md](../AGENTS.md).

The file never holds a secret. Where an alert needs one (a Slack webhook address, say), the file names the environment variable that holds it.

## Check it

```bash
pnpm wall:check path/to/statuswire.yaml          # a short report; exits 1 if anything is wrong
pnpm wall:check path/to/statuswire.yaml --json   # the same, as JSON, for scripts and agents
```

The check reads this repository's catalogue and makes no network request. To check against another catalogue, pass `--catalog` with a file or the address of a `/v1/vendors.json`.

## Example

```yaml
version: 1

services:            # catalogue ids, from /v1/vendors.json
  - github
  - stripe
  - aws

custom:              # status feeds the catalogue does not cover
  - name: Payroll provider
    url: https://status.example-payroll.com/history.rss

pins:                # only these parts count; "Group / Part" picks one part of a group
  github: [Actions, Webhooks]

order: [stripe, aws, github, Payroll provider]

alerts:
  - type: slack
    secret_env: STATUSWIRE_SLACK_WEBHOOK   # the variable's name, never the address itself
    services: [stripe, aws]
    maintenance: true                      # also planned maintenance; incidents only if left out
  - type: email
    to: [oncall@example.com]

inbound:             # the firm's own systems, by name only
  - name: payments-api
```

A fuller one is in [examples/statuswire.yaml](../examples/statuswire.yaml).

## The keys

| Key | What it holds |
| --- | --- |
| `version` | Always `1`. Required. |
| `services` | Catalogue ids. A vendor's name or domain is accepted, with a warning to use the id. |
| `custom` | Feeds outside the catalogue: `name` and `url` (https). |
| `pins` | Per catalogue service, the parts you use, named as they appear on its status page. |
| `order` | Service ids and custom feed names, in the order the firm wants them. Anything left out follows. |
| `alerts` | `type` (slack, teams, discord, webhook or email); `secret_env` for the first four, `to` for email; `services` (a list, or `all`, the default); `maintenance` (true or false, default false). |
| `inbound` | The firm's own systems, by `name`. Nothing connects to them. |

Any other key is an error, so a typo does not pass quietly.

## What the check refuses

- A service the catalogue does not have. It suggests the closest ids.
- Anything listed twice: a key, a service, a custom feed, a pin, an order entry, an inbound name.
- A custom feed whose `url` is not an http or https address.
- Anything that looks like a secret, anywhere in the file: a Slack, Discord or Teams webhook address, an address carrying a token or password, or a known token format. The error says what it looks like and never repeats the value.
- A `secret_env` that is not an environment variable name.

Part names under `pins` are not checked against the vendor's page; that needs the live page.
