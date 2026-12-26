# Deploying

How the hosted feed service is deployed, and what to do when a deploy goes wrong. To set up your own copy, start with [Run your own](run-your-own.md). The commands here work on any copy, from a checkout of this repo, with `wrangler` signed in to the account that runs it.

## A normal deploy

Merging to `main` deploys. The `CI` workflow ([ci.yml](../.github/workflows/ci.yml)):

1. runs the checks again and bundles the worker;
2. stops if `main` has moved on, because the newer commit's own run deploys instead;
3. lists the database migrations it is about to apply;
4. runs `pnpm run deploy`, which applies the migrations and then deploys the worker;
5. writes the version id and the rollback command to the run's summary;
6. checks that `/v1/current.json` and `/v1/vendors.json` answer with JSON.

It usually takes one to two minutes. A failed check in step 6 marks the run as failed but does not undo the deploy.

The deploy job needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the repo's `production` environment. Limit that environment to the `main` branch. Without them the job does nothing.

To deploy by hand, run `pnpm run deploy`. The workflow deploys the project's own copy with usage counts on. By hand, the same is `pnpm run deploy --var MCP_COUNT:on`; without it the counts stop until the next deploy from GitHub.

## OpenAI's domain check

Before OpenAI lists the MCP server, it checks who runs the domain. Its portal gives a token, and the worker serves it at `/.well-known/openai-apps-challenge`. Set it once; later deploys keep it:

```bash
pnpm exec wrangler secret put OPENAI_APPS_CHALLENGE
```

The token is not a secret once it is served. It is set this way so that it is not in the repo. Without it the address answers `404`.

## Database changes

Migrations are the numbered files in `migrations/`. They run before the new code, in order.

- The version already live runs on the new schema until the deploy finishes, and again after a rollback. So each migration must work with it: add first, and remove in a later deploy, once no live code uses the old part.
- Never edit a migration that has been applied. Add a new one.
- Try it on a local database first: `pnpm migrate:local`.

To see what is waiting on the live database:

```bash
pnpm exec wrangler d1 migrations list statuswire --remote
```

## When a deploy fails

- **A migration failed.** It is rolled back, and the ones before it stay applied. The worker is not deployed. Fix the migration and merge again.
- **The migrations worked but the deploy failed.** The old code is running on the new schema. Run the failed job again, or merge a fix. Applied migrations are not run twice.

## Roll back the code

```bash
pnpm exec wrangler rollback --message "Roll back a bad deploy"
```

This goes back to the version before the latest. For another one, put its version id after `rollback`. You can also do it in Cloudflare's dashboard, under the Worker's **Deployments**.

Then revert the pull request, or the next merge ships the fault again. A rollback does not change the database.

## Restore the database

This is the last resort: everything written after the chosen time is lost. D1 Time Travel goes back 30 days on the paid plan ([Docs](https://developers.cloudflare.com/d1/reference/time-travel/)).

```bash
pnpm exec wrangler d1 time-travel info statuswire
pnpm exec wrangler d1 time-travel restore statuswire --timestamp=2026-01-31T12:00:00Z
```

The restore prints a bookmark for the state before it. Keep it: restoring to that bookmark undoes the restore.

## Changes that touch both repos

The dashboard reads what this service publishes, and each repo deploys on its own.

- **Adding a field:** deploy it here first, then use it in the dashboard.
- **Removing something:** the dashboard stops using it first, then it goes from here. The files under `/v1` keep their shape, so nothing is removed from those.

The dashboard's side is in [its own deploy.md](https://github.com/boffti/statuswire/blob/main/docs/deploy.md).

## Pull requests from outside

Checks on a pull request run its code, without the Cloudflare secrets. In the repo's Actions settings, require approval for all external contributors; GitHub's default asks only for a person's first contribution. Read the change before you approve its checks, above all `.github/`, `package.json` and `pnpm-lock.yaml`. Merging is the approval to deploy.
