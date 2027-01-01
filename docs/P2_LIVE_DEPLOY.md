# P2 Live Deployment / الإطلاق الحي

## Local development / التطوير المحلي

- Run `npm run dev` to start both the Vite app and Hono API. Vite proxies `/api` requests to `API_PORT` (default `3000`).
- `npm run dev:web` starts only the frontend; use it when the API is already running separately or `VITE_API_BASE_URL` points to a reachable API origin.

## Before launch / قبل الإطلاق

- [ ] Create a production Supabase project, confirm backups, and apply every migration in filename order:
  `202612270001_p0_schema.sql` through `202612270006_p2c_live_hardening.sql`.
- [ ] Enable Supabase Realtime for `public.conversations` and `public.messages` in the `supabase_realtime` publication. Keep RLS enabled and forced.
- [ ] Generate a fresh 32-byte vault key on the server: `openssl rand -base64 32`. Store it in `VAULT_MASTER_KEY` in a secret manager; do not use the example value or commit it.
- [ ] Copy `.env.example` to `.env` on the deployment host. Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `API_PORT`, `PUBLIC_APP_URL`, and the exact browser `ALLOWED_ORIGINS`.
- [ ] Configure `TRIGGER_SECRET_KEY` and `TRIGGER_PROJECT_REF` for Trigger.dev. Deploy the self-hosted Trigger.dev services using [TRIGGER_SELF_HOST.md](./TRIGGER_SELF_HOST.md), then deploy the project's Trigger tasks.
- [ ] Configure `E2B_API_KEY` only on the API host if production sandbox execution is required. Never expose it through `VITE_*`.
- [ ] Configure `AI_API_KEY` and an OpenAI-compatible `AI_BASE_URL` for server-side agent replies. Configure `STT_API_KEY`, `STT_BASE_URL`, and `STT_MODEL` for Arabic voice transcription. Keep all three server-side.
- [ ] Configure Meta `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_GRAPH_API_VERSION`.
- [ ] Configure `CREEM_API_KEY`, `CREEM_WEBHOOK_SECRET`, and Creem product IDs; `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, and Polar product IDs; and `WHOP_API_KEY`, `WHOP_ACCOUNT_ID`, `WHOP_WEBHOOK_SECRET`, and Whop variant IDs. Use test/sandbox provider credentials first.
- [ ] Set `VITE_API_BASE_URL` in the frontend build if the API is hosted on a different origin. Build the frontend only with the public Supabase URL/key and API URL; no service keys or provider secrets belong in the Vite build.

## Deploy / النشر

1. Build and start the API with `docker compose -f docker-compose.production.yml up -d --build api`. Put `.env` beside the Compose file and keep it readable only by the deployment operator.
2. Deploy Trigger.dev using the self-hosted compose stack and the same production environment values for Supabase, Meta, AI, and STT.
3. Set the Meta callback URL to `https://<api-host>/api/webhooks/whatsapp`, enter the exact `WHATSAPP_VERIFY_TOKEN`, and subscribe to messages and message status events.
4. Set the billing webhook URL to `https://<api-host>/api/webhooks/billing/<creem|polar|whop>` and configure the matching provider signing secret. Polar and Whop use Standard Webhooks headers and their signed raw-body format. Use the API checkout endpoint for product sessions.
5. Ensure the app origin is in `ALLOWED_ORIGINS`; terminate TLS at a trusted reverse proxy. Forward `X-Forwarded-For` only from that trusted proxy because it is used by the in-process rate limiter.

## Live smoke test / اختبار حي

- [ ] Open `GET https://<api-host>/api/health`; verify only the expected readiness booleans are true. The endpoint never returns key values.
- [ ] Complete Meta's GET challenge and deliver one text message, one voice note, and one outbound status update. Confirm the conversation and message rows, transcript, status ticks, and automation run in Supabase.
- [ ] Deliver the same signed Meta event twice; confirm the database idempotency key prevents duplicate inbound messages.
- [ ] In Shadow mode, edit and approve a draft. Confirm a single outbound Meta message is appended to the thread. Test Human Takeover and quota exhaustion before enabling Auto-Pilot.
- [ ] Create a checkout in provider test mode and deliver a signed subscription event and a signed token-pack event. Replay each event and confirm subscription/top-up records do not apply twice.
- [ ] Submit a manual payment request as an agent; verify an owner can approve it once and that the token/budget limit update is atomic.
- [ ] Confirm the API container healthcheck, Trigger.dev task execution, CORS origin policy, and rate-limit behavior before switching customer traffic.

Never use real customer traffic until the smoke tests pass and webhook, API, and Trigger.dev logs have been reviewed for secret-free structured output.
