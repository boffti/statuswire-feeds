# For AI agents

## Writing a statuswire.yaml for a project

A `statuswire.yaml` lists the services a project depends on. It is only checked, with `pnpm wall:check`. It does not set up a wall or send alerts, and neither the dashboard nor the feed service reads it. Tell the person that before you start.

When someone asks for one, write it like this. The format is in [docs/statuswire-yaml.md](docs/statuswire-yaml.md).

1. **List the outside services the project depends on.** Look at package manifests (SDKs such as `stripe`, `@aws-sdk/*`, `openai`), infrastructure files (Terraform, Docker, CI config), environment variable names in example env files, and domains the code calls. Write down each service and where you saw it.
2. **Match each one to the catalogue.** The ids are in `lib/catalog.json` here, or at `/v1/vendors.json`. Use the id, not the name. If a service is missing, and it has a public status feed, add it under `custom` with that feed's address. If you cannot find a feed, leave it out and say so.
3. **Write the file.** Put it at the root of the project's repository. For alerts, choose an environment variable name for each webhook and write only that name in `secret_env`. Never write a webhook address, token or password into the file, even if you can see one.
4. **Run the check** and fix what it reports: `pnpm wall:check path/to/statuswire.yaml --json`. An unknown service comes back with the closest catalogue ids; pick one only if it is clearly the same service.
5. **Show the person the list:** each service, the evidence you found for it, anything you could not match, and each alert with the variable it expects. Let them remove or add services. Do not set the environment variables yourself.
