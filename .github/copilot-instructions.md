# Command System Copilot Instructions

## Product and source of truth
- Evolve Command System as an Arabic-first, RTL no-code database and automation product using Command System's own name, logo, and assets. Never use Airtable branding or assets. Product requirements live in [docs/AIRTABLE_SPEC.md](../docs/AIRTABLE_SPEC.md).
- Keep the existing React, TypeScript, Vite, Hono, Supabase PostgreSQL, Trigger.dev, E2B, WhatsApp Cloud API, and billing stack. Do not replace Hono with Fastify without explicit approval.
- Never add n8n, Teable, NocoDB, or GPL/AGPL/SUL dependencies. Check dependency licenses before adding packages.

## Work process and scope
- Inspect relevant code and tests before changes; extend the existing architecture rather than restarting it.
- Work on one approved phase at a time: document a plan, wait for approval, implement, then verify the user-visible workflow through UI, API, database persistence, and reload.
- Keep [docs/PROGRESS.md](../docs/PROGRESS.md) current with done, in-progress, and known-bug status. Commit after each approved working step. Never weaken or delete tests. Be explicit when a behavior could not be verified.
- Batch 1 (Phases 1-3 in `docs/AIRTABLE_SPEC.md`) is complete. Preserve all existing P0-P4 backend/security behavior and tests; do not begin Batch 2+ without approval.
- Do not leave persistent background servers running.

## Product data and UX
- Once approved in its implementation phase, every new workspace, base, table, and dashboard starts empty: no demo, mock, seed, sample-client records, or fabricated KPI values in product UI. Fixtures belong only in automated tests.
- Build Arabic-first, fully RTL screens. Put user-facing strings in centralized i18n resources; English and Spanish are later locales.
- Use design tokens for the Navy `#050b18` / Cyan `#00d4ff` dark theme and crisp light theme. Use `lucide-react` as the sole icon library; do not use emoji or Unicode glyphs as UI icons.
- Make controls keyboard-accessible and provide loading, empty, and error states on every screen.
- Keep modules small. The field type registry must own field validation, formatting, parsing, conversion, filtering, sorting, rendering, and editing behavior.

## Engineering
- Use strict TypeScript; do not introduce `any`. Use shared Zod schemas for client/server validation where data crosses the boundary.
- Add focused tests for behavior changes and run the narrowest relevant check, followed by the phase acceptance gate.
- Preserve existing patterns, localization, and intended behavior. Do not mix unrelated work into a change.

## Security and persistence
- Tenant data is isolated by `organization_id`. Enable and force RLS on every tenant table in each migration.
- Tenant writes go only through authorized `SECURITY DEFINER` RPCs with `SET search_path = public`; never add direct client write policies.
- Keep `log_audit_event` internal-only. Preserve explicit `authenticated` and `service_role` grants.
- Never expose secrets in browser code, logs, or `dist/`. Keep outbound URL fetching behind the DNS-pinned SSRF guard and make webhook HMAC verification fail closed.
- Keep data mutations auditable, permission-checked server-side, and covered by PGlite allow/deny tests.
