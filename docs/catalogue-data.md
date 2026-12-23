# Logos, profiles and the dependency map

Three things here are collected by a maintainer and kept in this repo, never read by the running service: each vendor's logo, its profile, and the map of who depends on whom that is built from the profiles.

## Logos

Each vendor's logo is the icon its own website gives browsers: the `apple-touch-icon`, a web manifest icon, a `<link rel="icon">`, or `/favicon.ico`, from the vendor's own domain or, failing that, its status page. The marks belong to their owners; they are shown only to say which service is which, as a browser tab or bookmark does. The MIT license does not cover them ([License](../README.md#license)).

They are collected once, by a maintainer, and kept in this repo, so a copy you run has them too:

```bash
pnpm logos                       # reads only vendors that have no logo yet
pnpm logos -- --only github,npm  # reads these again
pnpm logos -- --again            # reads every vendor again
```

The script follows the [reading rules](../CONTRIBUTING.md#reading-rules): one request at a time per site with a pause, `robots.txt` obeyed for pages and the usual icon addresses, and an icon the page itself links read even where `robots.txt` does not allow it, as the reading rules permit. It stops at a bot check or sign-in and never retries. It keeps a square icon of 64 pixels or more where there is one, scales it to 128 pixels (a smaller one to 64), and stores it as `logos/<id>.png`; a small plain SVG is kept as `logos/<id>.svg` when there is no such icon. A hosting platform's default icon (see `GENERIC` in `lib/icon.ts`) is never used. A mark drawn only in white on a clear background is redrawn in near-black, so it shows on the wall's light chip. `lib/logos.json` lists each logo, where it came from, and its tone. At the end it prints how many vendors have one and which do not. Vendors it could not get a logo for are listed in `lib/logos-missing.json`; `pnpm check` fails for a catalogue vendor that has neither a logo nor a place on that list, and for a listed vendor that has a logo.

The badge carries its logo inside the SVG, so it uses small copies kept in `logos/small/`: each PNG scaled to 48 pixels, and each SVG as it is. An SVG over 6 KB has no copy, and its vendor's badge shows no logo. After `pnpm logos`, run `pnpm logos:small` to make them again; `pnpm check` fails if a copy is missing or out of date.

[Your app](api.md#your-app) shows 64 vendors, listed in `lib/your-app.ts`. Their logos and the font are kept ready to use in `logos/your-app/`. Run `pnpm logos:your-app` to make them again after one of those logos changes; `pnpm check` fails until you do, and when a listed vendor leaves the catalogue, is renamed or loses its logo.

## Vendor profiles

`profiles/<id>.json` says, for each vendor, what it does and who for, and which providers it names, in its own words. Each fact is a quote cut from one of the vendor's own public pages, with that page's address and the day it was read, and any email address in it replaced by `[email]`; anything its pages do not say is marked unknown, with why (`robots`, `js-only`, `pdf`, `not-published` and so on). Nothing is filled in by hand or from memory. Providers come from the vendor's published subprocessor list, each row with its own purpose and location where the list gives them, or from a sentence in which the vendor says where it hosts. They are collected by a maintainer, like logos:

```bash
pnpm profiles                       # reads every vendor
pnpm profiles -- --only stripe,linear
```

It follows the same [reading rules](../CONTRIBUTING.md#reading-rules) and obeys `robots.txt` for every page. A page whose text has not changed keeps its old date and facts, so a re-run changes a file only where a vendor's page changed. A page that could not be read this time (an error, a refusal, a bot check, a `robots.txt` that could not be read, or a page that now needs JavaScript) keeps the facts it backed with their old dates, and the run says so; a page that was read and no longer says something, or that `robots.txt` now disallows, loses those facts. When the reader cannot find a vendor's list, a maintainer can add its address to `profiles/sources.json`; it is then read under the same rules. A maintainer can also mark an address there as not the vendor's own list (`notList`, for a list of another product the vendor owns); the reader then passes over it. `pnpm check` fails for a vendor with no profile, and for a fact with no quote, no source address or no date.

## Dependency map

`lib/dependencies.json`, served as `/v1/dependencies.json`, lists who names which of six providers (AWS, Azure, Google Cloud, Cloudflare, Fastly, Akamai) in its own profile. One link per vendor and provider, a published list before a sentence, the first row of a list when it names the provider more than once:

```json
{ "v": 1, "providers": { "aws": [{ "vendor": "calcom", "source": "list", "url": "https://cal.com/…", "checked": "2026-12-21", "says": "Database, object storage …" }] } }
```

`lib/graph.json`, served as `/v1/graph.json`, has the same shape and rules for every catalogue vendor any profile names (Stripe, OpenAI, Slack and so on), leaving out vendors nobody lists.

A link says the vendor lists the provider; it says nothing about which region or product, or about any incident. Rebuild both after `pnpm profiles` with `pnpm dependencies`; `pnpm check` fails when either is out of date, and for a link with no source address, no date, an unknown kind, or words that are not a row of that vendor's profile.
