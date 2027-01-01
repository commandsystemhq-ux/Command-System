# Command System Roadmap

## Active approved scope — Batch 3-B (Phases 9-10) IN PROGRESS
- [ ] Phase 9: complete the 10-layout data-bound interface builder, role visibility, and explicit draft/publish workflow.
- [ ] Phase 10: complete Omni preview/apply/undo, Field Agents with cost confirmation, public API/tokens, outbound webhooks, and developer docs.
- [ ] Verify the new workflows with focused Vitest/PGlite tests and the required Chromium interface flows.
- [ ] Release gate: typecheck, lint, full tests, build, bundle secret scan, `git diff --check`, and migration/live activation checklist.
- Current implementation is partial; do not mark Phases 9-10 build-complete until all gates pass.

## Earlier carry-forward items (outside the active Batch 3-B scope)
- [ ] Phase 4: linked records, lookup/count/rollup, safe formula AST, and dependency graph.
- [ ] Phase 5: persisted Kanban, Calendar, Gallery, Timeline, Gantt, List, and Map views.

## Completed approved scope — Batch 3-A (Phases 6-8)
- Status and local verification details are recorded in [docs/PROGRESS.md](./docs/PROGRESS.md).

## Completed approved scope — Batch 1 (Phases 1-3)
- [x] Phase 1: relational workspace data model, authenticated Hono/RPC API, client store, fractional ordering, and immutable operation log.
- [x] Phase 2: clean-empty customer grid, field registry, basic fields, anchored field creation, and accessible shell.
- [x] Phase 3: persisted per-view filters, sorting, grouping, coloring, hidden/reordered fields, and operation-backed undo/redo.
- Preserve existing Hono + Supabase PostgreSQL stack, all P0-P4 backend/security behavior, and existing tests.
- Offline/PGlite and Chromium acceptance gates passed for Batch 1; live Supabase verification remains pending until migrations `0011`–`0014` are applied to the project.
- Batch 2 and Batch 3-A implementation status is documented in [docs/PROGRESS.md](./docs/PROGRESS.md); Batch 3-B is the active approved scope above.

## P0 Foundation — COMPLETE
- [x] React/TypeScript/Vite/Tailwind RTL shell
- [x] Multi-tenant schema and 100% RLS
- [x] Security-definer RPC mutations
- [x] AES-256-GCM vault
- [x] Immutable audit log
- [x] Smart model routing and cost guardrails
- [x] PGlite allow/deny and unit tests
- [x] Exit gate: typecheck, tests, build

## P1 Command Brain v1 + Virtual Lab + Dynamic CRM v1 — COMPLETE
- [x] P1 tables, forced RLS, RPC-only writes, and audit logging
- [x] Command Brain: six-pillar architect, Arabic voice/text, validated blueprint generation and chat editing
- [x] Server-only isolated runner, local simulation, and bounded auto-debug loop
- [x] Five-persona stress tests and readiness scoring
- [x] Dynamic CRM grid, Kanban, calendar, and customer 360° timeline
- [x] Omnichannel local simulator with CRM/timeline sync
- [x] PGlite allow/deny and unit tests for P1 behaviors
- [x] Exit gate: typecheck, tests, build

## P2 Durable Automations + Official WhatsApp + Billing — BUILD COMPLETE
- [x] P2 tenant tables, forced RLS, audited RPCs, and idempotent token top-ups
- [x] Four-agent squad, dialect mirroring, lead scoring, and control modes
- [x] Trigger.dev durable workflow tasks and documented self-host setup
- [x] Official Meta WhatsApp Cloud API, webhook verification, and voice transcription adapter
- [x] Creem billing adapter, provider contracts, and manual payment workflow
- [x] Arabic RTL inbox, automation, and billing preview screens
- [x] Exit gate: typecheck, tests, build
- [ ] Live launch gate: onboard the first 3–10 paying customers

## P3-A Retention Core, Onboarding, Time Machine, and Stress Test — COMPLETE
- [x] P3 migration: 13 tenant-scoped tables, forced RLS, RPC-only writes, immutable audit logging, and PGlite coverage
- [x] Bounded PDF/menu/catalog/price-sheet extraction and authenticated SSRF-safe website/Instagram ingestion
- [x] Approved self-improving memory, normalized knowledge-gap tracking, and atomic owner-answer promotion
- [x] Blueprint snapshots, isolated staging branches, readiness-gated production deploys, and history-preserving rollback
- [x] CRM relation linking, safe duplicate merges, internal notes, team routing, SLA, ROI, and executive brief RPCs
- [x] Ten-persona stress suite with weighted readiness, transcripts, findings, and remediation
- [x] Exit gate: typecheck, lint (0 warnings), all 102 tests, production build, and `git diff --check`

## P3-B CRM, Collaboration, Analytics, and UI — BUILD COMPLETE
- [x] Safe formula evaluation, CRM relations/rollups, duplicate preview and audited merge
- [x] Team routing, internal-only notes and mentions, and SLA timers/countdowns
- [x] ROI aggregation, Arabic text/voice executive briefs, scheduled delivery, and dry-run-safe TTS/WhatsApp adapters
- [x] Arabic RTL screens: knowledge onboarding, memory learning, time machine, ten-persona lab, six CRM views, inbox collaboration, ROI and executive brief
- [x] Exit gate: typecheck, lint (0 warnings), all 114 tests, production build, `git diff --check`, and server-only bundle scan
- [ ] P3 live retention/revenue gate: validate with live customer data and confirm measurable outcomes
- [x] P3 scope closed; subsequent P4 work is tracked in the active section below

## P4 — BUILD COMPLETE

### P4-A Power, Automation, and Commerce — COMPLETE
- [x] P4 migration `202612270009`: 13 tenant-scoped tables, forced RLS, RPC-only writes, immutable audit logging, and globally idempotent payment webhooks
- [x] Atomic `mark_payment_link_paid_and_win_deal` (paid link and invoice, CRM stage `won`, timeline note, ROI revenue)
- [x] Multi-branch, multi-currency, and VAT calculations using exact integer (BigInt) minor-unit math
- [x] Normalized Instagram, TikTok/Snap/Meta lead, Salla/Zid/Shopify, and payment trigger parsers
- [x] SSRF-safe custom REST/GraphQL connector (reuses the DNS-pinned guard) and self-healing watchdog with schema-drift detection
- [x] Branded RTL quote/invoice HTML and deterministic PDF generation; fail-closed Moyasar/Tap/Stripe/Paymob adapters with dry-run fallback
- [x] Authenticated payment-link API and signed `/api/webhooks/payments/:provider` route
- [x] Exit gate: typecheck, lint (0 warnings), all tests, production build, `git diff --check`, and server-only bundle scan
- [ ] Live setup: verify Moyasar/Tap/Paymob request shapes in each provider sandbox before launch

### P4-B Studio, Broadcasts, A/B, Live Routes, and UI — BUILD COMPLETE
- [x] Chat ⇄ visual flowchart sync (typed DAG schema, Arabic/English chat commands, cycle/orphan rejection, round-trip to `automation_rules`)
- [x] Smart Broadcasts: segmentation with opt-out exclusion, timezone-aware quiet hours (midnight wrap), `max_per_minute` anti-ban spacing, safe personalization, per-minute Trigger.dev worker with send-time opt-out and quiet-hours re-checks
- [x] Auto A/B testing: sticky MD5 bucket assignment (shared by TS and SQL), min-sample guard, z-test confidence, 100% auto-promotion of a winner
- [x] Migration `202612270010`: service-role-safe Watchdog logging, atomic trusted-patch auto-fix, broadcast status/delivery RPCs, deterministic A/B assignment and guarded conclusion
- [x] Live routes: signed `/api/webhooks/triggers/:provider` (drift → Watchdog incident), Watchdog auto-fix, SSRF-safe custom API test, BigInt invoice creation, broadcast scheduling
- [x] Arabic RTL screens: visual studio, integrations & Watchdog, commerce/invoices/payment links, smart broadcasts & A/B (demo fallback without env vars)
- [x] Exit gate: typecheck, lint (0 warnings), all tests, production build (no chunk warnings), `git diff --check`, and server-only bundle scan
- [ ] Live commerce revenue gate: first real paid invoices and a quiet-hours-compliant broadcast on a production number
- [ ] Provider sandbox checks before live traffic: signature headers for TikTok/Snap/Zid/Salla, Moyasar/Tap/Paymob request shapes, WhatsApp broadcast template approval
- [ ] P5+ features — out of scope

## P5 — قريباً
- [ ] Scope to be defined

## P6 — قريباً
- [ ] Scope to be defined
