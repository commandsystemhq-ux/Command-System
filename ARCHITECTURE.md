# Architecture: Command System P0

Command System is an Arabic-first, RTL React/TypeScript/Vite/Tailwind application backed by Supabase PostgreSQL.

## P0 boundaries
- Multi-tenant organizations with RLS, helper functions, and `security definer` RPC mutations.
- AES-256-GCM encrypted vault; ciphertext is only returned and decrypted server-side.
- Immutable append-only audit logs.
- Smart model routing, token/cost metering, and atomic budget guardrails.
- PGlite/Vitest verifies the exact migration SQL and allow/deny behavior.

## Security model
- PostgreSQL RLS is enabled and forced on every tenant table.
- Tenant mutations exist only through RPC functions using `SECURITY DEFINER`, `SET search_path = public`, explicit `auth.uid()`, and role checks.
- Secret RPC reads return metadata and masked previews only; ciphertext, IV, and auth tags are never exposed to client roles.
- No secrets are stored in client code, environment variables used by the browser, logs, or metadata.

## Future boundaries
- Trigger.dev Apache 2.0 may provide durable workflows in P1+.
- E2B microVMs may provide isolated execution in P2+.
- n8n is explicitly prohibited.
