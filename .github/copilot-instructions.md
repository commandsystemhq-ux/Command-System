# Copilot Instructions

Active priority: P4 IN PROGRESS (P4-A only).

- Follow strict TypeScript and existing project patterns.
- Tenant writes are RPC-only; never add direct INSERT, UPDATE, or DELETE client policies.
- Every migration must enable and force RLS.
- Every security-definer function must use `SET search_path = public`.
- Keep P0-P3 frozen; defer P4-B UI, broadcast execution, A/B testing UI, chat/canvas synchronization, and all P5+ scope.
- Never add n8n.
