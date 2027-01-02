# Command System CRM Master Plan

## Purpose and scope

Make Command System's customer-facing CRM useful for day-to-day contact and deal work while preserving its Arabic-first RTL workspace, existing Hono/Supabase/Trigger.dev/WhatsApp stack, and separate Airtable-style data workspace.

This plan has two levels only. Level 1 is the requested near-term CRM usability pass. Level 2 describes the operational data and workflow foundations needed for a dependable CRM. Level 2 is grounded in the existing product requirements in `AIRTABLE_SPEC.md` and CRM engines in the repository. It is a planning scope, not approval to begin implementation.

## Non-negotiable product rules

- New workspaces, bases, tables, CRM templates, and dashboards contain no records unless a user explicitly creates or imports them. Never show invented customers, deals, revenue, or activity.
- Every dashboard count, chart, and list is computed from accessible persisted records. Empty data produces an honest empty state, not sample cards or fabricated metrics.
- UI remains Arabic-first, RTL, keyboard-accessible, consistent with the approved design tokens, and uses `lucide-react` for icons.
- Keep the current React/TypeScript/Vite, Hono, Supabase PostgreSQL, Trigger.dev, E2B/local simulator, WhatsApp, and billing architecture. Preserve `/`'s customer journey and `/#/admin`.
- Tenant data remains organization-scoped. Mutations use authorized server-side paths, enforce permissions, and leave auditable history.
- Do not implement a level or task until its plan and acceptance gate are approved. This document does not authorize application-code changes.

## Level 1 — Day-one CRM usability

The ordered implementation list and end-to-end acceptance tests are maintained in `PROGRESS.md`. The six deliverables are:

1. **Useful empty-table defaults:** every existing empty table is repaired to have a primary text `الاسم`; the CRM template creates `جهات الاتصال`, `الشركات`, and `الصفقات` with empty CRM fields, no sample rows.
2. **One row-control column:** combine row number, selection, and expand affordances in one 64px column; reveal controls on hover, focus, or selection; remove the separate `⋯` column and stray divider lines.
3. **Real row context menu:** right-click opens an in-bounds accessible menu at the pointer with Lucide icons, separators, and destructive red delete; support keyboard invocation and Escape.
4. **Split record side panel:** separate editable fields from a persisted activity timeline containing notes, calls, stage/field changes, and comments; preserve grid context.
5. **Unified CRM template and deals Kanban:** create real relational workspace tables and a Kanban over the same persisted deal records; show deal name, value, owner, and next activity, with stage moves surviving reload.
6. **Today dashboard:** show overdue follow-ups, deals by stage, and new contacts from persisted records only; show accurate zeros and clean empty states.

### CRM template field proposal

For `جهات الاتصال`, create empty fields `الاسم` (primary text), `الهاتف`, `الحالة`, `المسؤول`, and `ملاحظات`. For `الشركات` and `الصفقات`, use corresponding primary `الاسم` fields plus the relation, status, value, owner, and next-activity fields required by their views. The owner approved this allocation on 2027-01-02. Creating the template must never create example records.

### Cross-cutting honesty and assistant work

- Remove the canned quick-reply pills and any canned-success behavior from the customer-facing chat. The exact four requested strings are currently listed in the legacy Engineer chat path, not `AssistantDrawer.tsx`; verify and remove them at their rendered source.
- Keep the Assistant Drawer's preview-before-apply and undo flow, but require a real configured LLM. Remove deterministic product-facing response generation; if unconfigured, show an explicit Arabic configuration message.
- Add server-only web search with fixed HTTPS provider endpoints, strict timeout/response validation, and structured citations. Do not fetch model-returned citation URLs; that avoids turning search into an arbitrary URL-fetch/SSRF primitive.
- Automation/integration UI reports “connected” or “active” only from server-confirmed configuration/state. Local toggles are not connection evidence.
- Remove the ambiguous `عودة إلى التجربة` top-bar control; this was explicitly selected over relabelling it on 2027-01-02.

## Level 2 — Operational CRM foundations

1. **Canonical tenant-scoped CRM records:** contacts, companies, deals, and activities have stable IDs, validated fields, durable CRUD, and survive reload. Define an explicit integration boundary between the legacy CRM model and `at_*` workspace model rather than letting them silently diverge.
2. **Relationships and ownership:** deals link to contacts/companies; records can have owners and activity references. Cross-tenant and unauthorized access is rejected server-side.
3. **Durable pipeline lifecycle:** stage changes, deal value, owner, and close/follow-up dates persist and are auditable. Kanban drag/drop updates the same record as the grid and detail panel.
4. **Activity and follow-up lifecycle:** calls, notes, messages, tasks, due dates, completion, and overdue status use persisted timestamps and a documented timezone rule.
5. **Permissions and auditability:** workspace roles and table/field-level access are enforced on reads and writes; meaningful changes record actor, before/after values, and time.
6. **Real CRM workflows:** automations and WhatsApp actions originate from persisted CRM events, execute through existing server-side engines, expose honest pending/success/failure state, and never report a dry run as a real delivery.

## Release gate

For each approved level, test the full user workflow through UI, API, database persistence, and reload. Include empty-state checks, role allow/deny checks, keyboard/accessibility coverage, and RTL dark/light visual checks at 1366×768 and 1920×1080. Run typecheck, lint with zero warnings, the test suite, production build, and `git diff --check`. Label external Supabase/provider behavior unverified when the required live environment is unavailable.
