# Copilot Instructions

- Follow strict TypeScript and existing project patterns.
- Tenant writes are RPC-only; never add direct INSERT, UPDATE, or DELETE client policies.
- Every migration must enable and force RLS.
- Every security-definer function must use `SET search_path = public`.
- Keep P0 scope locked: no E2B, dynamic CRM views, Trigger.dev, WhatsApp, or billing.
