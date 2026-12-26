---
name: check-project-services
description: List the outside services a code project depends on and check what each one reports on its status page. Use when someone asks which services a project uses, whether any of them has an incident, or for a check before a deploy or release.
---

# Check the services a project depends on

1. **Find the services** in the project's files:
   - Package manifests: SDKs such as `stripe`, `boto3` or `openai`.
   - Infrastructure and CI files: Terraform, Docker, workflow files.
   - Variable names in example env files, such as `.env.example`. Do not open `.env` or other files that hold real secrets.
   - Host names that the code calls.
2. **Match each one** with `find_vendor`. Use the id it returns. Keep a list of services with no match.
3. **Check them together.** Call `current_problems` once with all the ids. It takes up to 200.
4. **Answer** with:
   - The services that report a problem, with the incident's title, its time and a link.
   - The services whose page could not be read (`unknown`).
   - The number of services that report nothing open.
   - The services that statuswire does not have.
   - For each service, the file where you found it.

Send only service names and ids to statuswire. Do not send code, file paths, host names of your own systems or secrets.

"Nothing open" means that the service reports no incident. It does not prove that the service works.
