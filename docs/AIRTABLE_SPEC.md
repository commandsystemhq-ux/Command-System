# Command System relational workspace specification

This is the product specification for Command System's own Arabic-first, RTL database and automation workspace. “Airtable-class” describes the product category and interaction quality only; Command System must use its own brand, name, logo, and assets.

Implementation is phase-gated. Do not begin a phase before its predecessor's acceptance criteria pass and the project owner approves the phase. This roadmap does not override the active repository milestone: P4-A only; P0-P3 stay frozen, and P4-B UI, broadcast execution, A/B UI, chat/canvas synchronization, and P5+ remain deferred until that scope is explicitly changed.

## 1. Architecture and data model

- Preserve the existing React + strict TypeScript + Vite frontend, Hono API, Supabase PostgreSQL, Trigger.dev (Apache-2.0), E2B microVM execution, WhatsApp Cloud API, and billing integrations. Do not migrate to Fastify without approval.
- Use the hierarchy `Workspace > Base > Table > Field / Record / View`. A user-facing workspace/base/table must be separately addressable and permission-scoped.
- Use stable Field IDs and store record values as JSONB keyed by Field ID. Renaming or deleting a field must not rewrite all record values; changes are represented in schema/operation metadata.
- Record operations as `{who, what, before, after}` for undo/redo, revision history, collaboration, and automation triggers.
- Design realtime updates as deltas. Use optimistic UI with explicit rollback on failed writes.
- Maintain a dependency graph with cycle detection for formulas, lookups, and rollups.
- Use fractional indexing for user-controlled row and field order.
- Target bidirectional grid virtualization, server-side filter/sort/group/pagination, 50,000 records × 40 fields, and under 300 ms local save latency.
- Every newly created workspace/base/table/dashboard starts completely empty. Demo fixtures are allowed only in automated tests; never prefill product workspaces or show invented metrics.

## 2. App shell and navigation

- Keep a single horizontal top bar: base menu; `Data | Automations | Interfaces | Forms`; save state; undo, redo, history, theme, assistant, and share.
- Table tabs support add/import, rename, duplicate, delete, hide, and reorder. Use a clean horizontal scroller without decorative or stray scroll arrows.
- A collapsible views sidebar supports create, search, rename, duplicate, delete, reorder, personal views, and locked views.
- The view toolbar supports hide fields, filter, group, sort, color, row height, search, and share-view. Display an active-rule count for applicable controls.
- Respect RTL at every viewport. All copy is localized; dark/light colors, spacing, and typography come from design tokens.
- Use `lucide-react` consistently for icons; no emoji or Unicode glyphs as UI icons.

## 3. Grid view

- Sticky header and primary field; resizable/reorderable columns; row numbers; multi-select and bulk actions.
- Keyboard behavior: arrows, Enter, Tab/Shift+Tab, Escape, Delete, range selection, TSV copy/paste, and fill handle.
- Expand a record into a side panel with all fields, comments and `@mentions`, and revision history.
- Provide row/cell context menus and a per-column summary bar (count, empty, filled, unique, sum, average, min, max, percent).
- Provide one add-row affordance and one floating add control; neither may overlap the summary bar.
- Preserve spreadsheet performance with virtualized rendering and server-side query operations at the architecture target above.

## 4. Fields and Field Agents

Support 28 field types:

1. Single-line text.
2. Long text, optionally rich text.
3. Attachment.
4. Checkbox.
5. Single select.
6. Multiple select with colored options.
7. Workspace user.
8. Date/time field with date-only or date-and-time display configuration.
9. Phone (`dir="ltr"`).
10. Email (`dir="ltr"`).
11. URL (`dir="ltr"`).
12. Number.
13. Currency, configurable per base with BigInt-safe minor-unit arithmetic.
14. Percent.
15. Duration.
16. Rating.
17. Formula using a safe AST parser, never `eval` or `new Function`. Support `IF`, `SWITCH`, `AND`, `OR`, `NOT`, `CONCATENATE`, `LEFT`, `RIGHT`, `MID`, `LEN`, `FIND`, `SUBSTITUTE`, `LOWER`, `UPPER`, `TRIM`, `SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, `ABS`, `MOD`, `TODAY`, `NOW`, `DATEADD`, `DATETIME_DIFF`, `DATETIME_FORMAT`, `BLANK`, `ERROR`, `ARRAYJOIN`, and `RECORD_ID`; provide autocomplete and clear errors.
18. Linked record, with searchable picker and one-way or bidirectional one/many relationships.
19. Lookup.
20. Rollup.
21. Count.
22. Created time.
23. Last modified time.
24. Created by.
25. Last modified by.
26. Autonumber.
27. Barcode.
28. Button (open URL or run automation).

Keep the field catalog at 28 types: date-only and date/time are configurations of the same date-time field type, not separate registry types.

Each field-type registry entry owns validation, format, parse, convert, filter operators, sort, cell renderer, and editor. Field Agents are configurations attached only to supported fields; do not create a standalone “AI” field type. Agents may summarize, classify, extract from attachments, or generate text, per record or in batches with a cost estimate.

The add-field control is a compact anchored popover next to `+`, not a large centered modal. Include search, icon, name, type options, default value, description, and Create. Field menus include edit, duplicate, insert before/after, set primary, copy field URL/ID, description, permissions, sort both directions, filter, group, hide, delete with dependency preview. Type conversion previews data loss and supports undo.

## 5. Filter, sort, group, and color

- Use field-type-specific filter operators and nested AND/OR groups; support relative dates such as today and last seven days.
- Support multi-key sorting.
- Support up to three collapsible group levels and per-group summaries.
- Color records by select value or conditions.
- Persist all query and display settings independently for each saved view.

## 6. Other views

- Grid.
- Kanban with drag between select/user stacks.
- Calendar with month/week modes and drag-to-reschedule.
- Gallery using attachment covers.
- Timeline.
- Gantt with dependencies.
- Hierarchical List using record links.
- Map, preserving the existing map capability.
- Every view has its own settings panel and can offer creation of a missing required field.

## 7. Forms

- Drag-and-drop form builder with selected table/fields, required fields, help text, defaults, and conditional visibility.
- Configure cover/logo, title, description, submit label, and thank-you content.
- Provide a live interactive preview and a separately enabled public share link.
- Public forms never expose private base data. Enforce server-side submission validation, spam controls, and rate limits.
- Successful submission creates the destination table record and emits the `form_submitted` automation event.

## 8. Interfaces

Build custom data-bound pages above tables. Supported layouts: list, gallery, kanban, calendar, timeline, record review/detail, dashboard, form, overview, and blank. Include page filters, search, interactive buttons, and per-role visibility. Keep draft/publish separate from access permissions; no interface is publicly published by default.

## 9. Automations

Triggers: record created, record updated, record matches conditions, record enters view, form submitted, scheduled time, webhook received, and button clicked.

Actions: create/update/find records; email and WhatsApp; HTTP request; Slack message; and safely sandboxed script. Support conditions, loops, variables from earlier steps, per-step tests, on/off controls, run history with errors/retry, and durable background work through Trigger.dev (Apache-2.0). Add loop protection and permission checks.

## 10. Sharing, data, and API

- Authenticate users and enforce owner, creator, editor, commenter, and read-only roles server-side.
- Enforce table-level and field-level permissions on every read/write path, including automation and AI operations.
- Support email invitations and read-only share links with optional password.
- Support CSV/XLSX import with type detection, export, and trash with restore.
- Support base snapshots and safe restore.
- Provide REST API personal tokens, pagination, rate limits, webhook management, and API documentation.
- All tenant writes use authorized security-definer RPCs with `SET search_path = public`. Migrations enable and force RLS on each tenant table. `log_audit_event` remains internal-only.

## 11. AI assistant

- Assistant can help create tables, fields, views, and automations; it creates records only when explicitly requested.
- Preview consequential changes before applying. Respect workspace/table/field permissions and make mutations auditable and undoable.
- Never inject default/fake clients, metrics, or other seed data.
- AI credentials and calls remain server-side.

## 12. Phases and acceptance gates

Each phase requires explicit approval, its listed checks, persistence across reload, and RTL/dark/light verification at 1366px and 1920px. Do not start the next phase while a prior gate is incomplete.

0. **Audit:** Map current code and local uncommitted changes. Inventory working, partial, fake UI, and missing features; document visible defects and every product-facing demo/mock/seed source.
1. **Data model:** Stable field IDs and JSONB values; API, auth, persistence, operation log; new workspaces and bases stay empty. Verify create/edit/reload and empty-state survival.
2. **Grid and basic fields:** Grid/basic field behavior, anchored add-field popover, field header menus, and clean empty states.
3. **Query and saved views:** Filter, sort, group, color, hide, saved views, undo/redo.
4. **Relations and formulas:** Linked records, lookups, rollups, counts, formula dependency graph, safe AST and autocomplete.
5. **Views:** Kanban, calendar, gallery, timeline, Gantt, list.
6. **Forms, sharing, permissions, import/export.**
7. **Realtime collaboration, comments, and history.**
8. **Automations.**
9. **Interfaces.**
10. **AI, public API, and webhooks.**

Phase order is a product roadmap, not permission to bypass the active repository milestone or owner approval.
