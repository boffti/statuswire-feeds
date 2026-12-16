## What this changes

<!-- One or two plain sentences. -->

## Trust check

TRUST.md says what statuswire-feeds reads, stores and sends. Answer each question. If any answer is yes, update TRUST.md in this pull request.

- [ ] **Permission.** Does this add a permission, scope or access to any outside system? No / Yes: ...
- [ ] **Stored field.** Does this store anything new, in the database, the file bucket or a file, or keep something longer? No / Yes: ...
- [ ] **Outbound connection.** Does this add a request to anywhere new? That includes a new vendor host, telemetry, and anything a build tool fetches. No / Yes: ...
- [ ] **Secrets.** Does this read a secret value? It must not. No / Yes: ...

## Checks

- [ ] `pnpm check`
