# Contributing

Small pull requests are welcome. Please do not report a security problem in an issue or pull request: [SECURITY.md](SECURITY.md) says how to do it privately.

## Run it

You need Node 24 and pnpm.

```bash
pnpm install
pnpm check   # every check, then the types; run it before you open a pull request
```

`pnpm check` reads no vendor. `pnpm read` does one real pass over every vendor, so use it sparingly. The README has the [local worker](README.md#run-it-on-your-machine) and [Docker](README.md#run-in-docker).

A pull request that changes what the service reads, stores or sends also updates [TRUST.md](TRUST.md).

## Add a vendor

1. If the vendor publishes a feed, or is on Statuspage, follow [Add a vendor](https://github.com/boffti/statuswire#add-a-vendor) in the dashboard repo. Its script finds the address and writes `lib/catalog.json`. Copy that file here. If the vendor needs an adapter, write one first (below).
2. Give the vendor the next free number in `lib/numbers.json`. A number is never changed or reused. Both repos keep the same file.
3. Get its logo with `pnpm logos -- --only <id>`, look at the new file in `logos/`, then run `pnpm logos:small`. If none is found, add the id to `lib/logos-missing.json`.
4. Make its profile with `pnpm profiles -- --only <id>`, then run `pnpm dependencies`.
5. Run `pnpm check`.

## Add an adapter

An adapter is for a vendor that publishes its own data format. [Write an adapter](README.md#write-an-adapter) has the steps and an example.

## Reading rules

The full rules are in [How vendor pages are read](https://github.com/boffti/statuswire/blob/main/TRUST.md#how-vendor-pages-are-read). In short:

- Read public pages only, and say who is asking: keep the `statuswire` user agent.
- Read at a polite pace. While you work, save one answer and use that.
- Follow the site's `robots.txt`. The only exceptions are the two kinds of address the full rules name, which vendors document or link for machine reading.
- Never get past a bot check, a CAPTCHA or a sign-in. A vendor that can only be read that way is left out.
