# Security policy

## Report a problem privately

Please do not open a public issue for a security problem.

Use GitHub's private vulnerability reporting for this repo:

1. Open the repo's **Security** tab. On current GitHub it may be named "Security and quality".
2. Choose **Report a vulnerability**.
3. Fill in the form. Say what you found, how to reproduce it, and what harm it could do.

Only the maintainers see the report. No email address is needed, and none is published.

## What we will do

- We will acknowledge a report within 7 days.
- We will tell you whether we think it is a real problem, and keep you updated.
- We will fix real problems in the open, with a GitHub security advisory, and credit you if you want that.
- There is no bug bounty. statuswire is free and funded by donations only.

## What counts

Reports about these are welcome:

- The public addresses (`/v1/current.json`, `/v1/vendors.json`) or the worker behind them. For example a way to write, read something that should not be public, or make the worker send requests it should not.
- The adapters. For example a vendor's page that makes an adapter run code, fill the database with junk, or publish a false "all clear".
- Anything that makes the service send or keep data it says it does not. See [TRUST.md](TRUST.md).
- Build problems. For example a workflow that can be abused.

Not in scope: a vendor's status page being wrong, slow or down, and anything that needs access to your own Cloudflare account.

## Supported versions

statuswire-feeds is at version 0.1 and has no stable releases. Fixes go to the `main` branch.

## Workflows

The workflows in `.github/workflows` pin every action to a full commit hash, keep credentials out of the checkout, and give each job only the permissions it needs.
