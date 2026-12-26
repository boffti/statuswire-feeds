# statuswire plugin

Is it us, or them? When a build, a deploy or an API call fails, this plugin checks what the services you depend on report on their own public status pages.

It covers more than 900 services, such as GitHub, AWS, Stripe, npm and Cloudflare. It needs no account and no key.

## Ask

- "Does GitHub report a problem right now?"
- "Our checkout fails. We use Stripe, Twilio and AWS. Is it us, or them?"
- "Check the services this project depends on before I deploy."

## What is in it

| Part | What it does |
| --- | --- |
| Skill `is-it-us-or-them` | Compares a failure with what the services involved report |
| Skill `check-project-services` | Finds the services a project uses and checks them all |
| Connector `statuswire` | Four read-only tools: `find_vendor`, `vendor_status`, `current_problems`, `vendor_history` |

The plugin has no hooks, runs no program and installs no package.

## What it sends

The tools send a question to `https://feeds.statuswire.foo/mcp`: a service's name or id, a list of ids, or a number of days. The skills tell the assistant to send no code, file paths or secrets.

The server uses the question to answer and does not keep it. It keeps daily totals of which tools are called and which services in its catalogue are asked about, and never who asked. Your IP address is used for a rate limit and is not stored by the service's code. [TRUST.md](https://github.com/boffti/statuswire-feeds/blob/main/TRUST.md) has every detail. The privacy policy is at [statuswire.foo/privacy](https://statuswire.foo/privacy).

## Limits

statuswire repeats what each service says about itself. It does not test the services. A service can report a problem late, or not at all.

statuswire is not affiliated with the services it lists.

## Help

[Open an issue](https://github.com/boffti/statuswire-feeds/issues/new/choose) or read [statuswire.foo/support](https://statuswire.foo/support).
