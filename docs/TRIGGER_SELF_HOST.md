# Self-host Trigger.dev

Trigger.dev is the durable-workflow engine for P2. Its upstream source is published under the Apache License 2.0. Self-hosting does not remove the license obligations: retain applicable license and notice files, review the licenses of dependencies and deployment images separately, and consult qualified counsel for legal advice.

This repository uses Trigger.dev only. It does not use n8n.

## VPS deployment

Use a supported Docker Engine and Docker Compose v2 installation. Follow the current [official Trigger.dev self-hosting guide](https://trigger.dev/docs/self-hosting/docker) and its [self-hosting overview](https://trigger.dev/docs/self-hosting/overview); the upstream deployment layout and required secrets can change between releases.

1. Clone the official repository at a reviewed, pinned release/tag into `.trigger.dev-upstream/` beside this project. Do not expose the upstream deployment directory or its generated secrets in a public web root.
2. From that checkout, follow its instructions to generate production secrets and configure the webapp, worker, registry, public URLs, TLS termination, and persistent storage. The generated `.env` belongs only on the VPS and must never be committed.
3. Build and start the official webapp and worker compose services through this repository's include file:

   ```sh
   docker compose -f trigger/docker-compose.selfhost.yml up -d
   ```

   Compose includes the upstream `webapp/docker-compose.yml` and `worker/docker-compose.yml` files. Keep both upstream files and their generated configuration at the documented relative paths.
4. Put the dashboard/API behind HTTPS, restrict the dashboard and worker/registry access, back up PostgreSQL and object storage, and monitor disk usage and task-event retention.
5. Configure the Trigger.dev project to use this repository's `trigger.config.ts`; set `TRIGGER_PROJECT_REF` and the server-only `TRIGGER_SECRET_KEY` in the worker/runtime environment. Also configure the server-only Supabase service credentials there so tasks can call the P2 RPCs.
6. From the application checkout, use the Trigger.dev CLI version supported by the pinned upstream release (`npx trigger.dev@latest dev` for local task development, or `npx trigger.dev@latest deploy` to deploy). Configure its API URL and access token for the self-hosted instance as described by the official guide.
7. Verify a test run, a long wait, restart recovery, retry behavior, and the scheduled auto-handback before enabling customer traffic.

The repository's compose file deliberately includes upstream service definitions rather than copying or modifying Trigger.dev's deployment stack. This keeps the operational defaults and licensing notices tied to the reviewed upstream version.

## Local development

When `TRIGGER_SECRET_KEY` is absent, `src/server/automation/triggerClient.ts` invokes the deterministic in-process runner. It does not sleep for long intervals: inbound follow-ups remain marked as locally scheduled, while direct local workflow runs immediately recheck their state. With Trigger.dev configured, `noReplyFollowupTask` uses a durable wait and resumes after the requested delay.

Never expose `TRIGGER_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, Meta app secrets, access tokens, or billing provider secrets to browser code.
