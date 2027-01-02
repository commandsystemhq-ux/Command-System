# Command System workspace — Batch 1 progress

**Audit date:** 2026-12-31
**Active scope:** The customer flagship journey at `/` is implemented: calm chat, clarifying interview, sandbox progress, live trial CRM/simulator, WhatsApp connection, iterative chat edits, and subscription CTA. Steps 1–3 UI redesign remain complete, while Batch 3-B live activation remains subject to its environment checklist below.
**Step 2 verification:** 419 tests passed; typecheck, lint (0 warnings), and build passed. Chromium QA passed at 1366×768 and 1920×1080 in dark/light themes, plus 1000×768 compact mode. Screenshots are saved in `../tmp-qa/`.
**Preserve:** Existing Hono + Supabase PostgreSQL stack, P0-P4 backend/security behavior, and all existing tests. No Fastify migration.
**Batch 2 implementation status:** Complete for implementation and local/PGlite verification. Live Supabase verification remains pending until migrations `0011`, `0012`, and `0013` are applied in the Supabase SQL Editor.
**Batch 3-A implementation status:** Complete for implementation and local/PGlite verification. Live Supabase verification remains pending until migrations `0011`–`0014` are applied in SQL Editor.

Phase 0 audit findings below remain the baseline for Batch 1. This covers tracked app, server, trigger, migration, test, config, and documentation sources. Generated dependencies/build outputs (`node_modules`, `dist`) are not treated as source. Pre-existing uncommitted Airtable changes are not assumed shipped.

## Current repository and stack

- React 19, TypeScript, Vite 8, Tailwind CSS 4 and Supabase client in the browser. `App.tsx` routes `/` to `AirtableShell`; `/#/admin` lazy-loads the separate operator console.
- Hono 5 with `@hono/node-server` owns the API. Routes/services use Zod schemas, Supabase RPCs, auth, webhook handlers, billing, WhatsApp, automation, and server-side sandbox clients.
- Supabase PostgreSQL is the tenant persistence layer. Migrations define organization-scoped entities, forced RLS, and security-definer RPC mutations. The local PGlite helper executes migration SQL for regression tests.
- Trigger.dev is already used for background automation, WhatsApp, executive brief, and broadcast tasks. E2B and a local simulator support isolated execution / preview. Existing adapters cover WhatsApp Cloud API, billing, and commerce.
- **Recommendation: keep Hono + Supabase Postgres.** This is the existing deployed/tested stack with auth, RLS/RPC behavior, PGlite migration tests, and existing Hono routes. Switching to Fastify would add migration risk and duplicate established boundaries without solving the missing workspace data model.
- Batch 1 provides a tenant-scoped relational schema and Hono RPC/snapshot routes for workspaces, bases, tables, fields, records, views, and operation history. The browser store uses the authenticated API when configured and an initially empty local fallback only when Supabase credentials are genuinely absent. Per-view configuration persists across reloads; Undo/Redo uses operation batches in the API and local fallback.
- `previewMode` is selected when Supabase browser URL/key are absent. Preview can still seed records in older CRM/operator flows; the customer workspace bootstrap now starts with an empty base. Existing `crm_records` remains a separate data model.

## Local changes and temporary files

Current branch is `main`, at `82b7cae`, synced with `origin/main` at audit start. The working tree is not clean:

- Pending Airtable UI changes: `src/components/airtable/AirtableShell.tsx`, `DataGridView.tsx`, `FormsTab.tsx`, `airtable.css`, `scripts/verify-ui.mjs`.
- Pending additions: `src/lib/airtable/fieldTypes.ts`, `tests/ui/airtableFieldTypes.test.ts`.
- At audit time, `supabase/ALL_0001_to_0011.sql` and `supabase/ALL_0002_to_0010.sql` were untracked aggregate copies, not ordered Supabase migrations.
- At audit time, `supabase/ALL_0002_to_0010.sql` and ignored `temp_run_0002_to_0010.sql` had identical SHA-256 (`C155D1A219251CA5F3DA7084E20677E0A7C574824DB654A507221D441F96B392`).
- `supabase/ALL_0001_to_0011.sql` aggregated migrations 001–010 but did not include `202612300011_lockdown_security_definer_rpcs.sql`.
- **Owner approved cleanup:** removed both `supabase/ALL_*.sql` files and the byte-identical ignored `temp_run_0002_to_0010.sql`. Canonical files under `supabase/migrations/` were not touched.
- `tmp-qa/` is locally excluded through `.git/info/exclude`; it is generated QA output and not source.

## Feature inventory

Status meanings: **working** = real behavior exists with relevant coverage; **partial** = a useful subset exists, but key acceptance behavior is absent; **fake UI** = visible interaction/data is hard-coded or only changes component state; **missing** = no implementation found.

| Area / requirement | Status | Audit finding |
|---|---|---|
| Customer route and four-tab shell; separate admin route | partial | `/` renders `AirtableShell` and four labels; admin remains a separate lazy route. Shell behavior exists but responsive CSS has layered conflicting overrides and was not proven across all widths/locales. |
| Workspace → Base → Table navigation | partial | Workspace/base/table create and snapshot reads use tenant-scoped RPCs; duplicate/import/export and some metadata edits still use browser state. |
| New empty workspace/base/table/dashboard | partial | The workspace/base bootstraps empty and the first table is explicit. Interfaces now show empty performance/inbox states rather than fabricated KPIs; the designer itself is not implemented. |
| Table tab menu (rename, duplicate, hide, delete, CSV export) | partial | Local client operations exist; ordering, descriptions/color, and records are not a server model. Repeated `▾` table dropdown buttons are visible; no distinct horizontal scroll arrows were found in markup, but the dropdown chevrons read as repeated stray arrows. |
| CSV/TSV/JSON/PDF import | partial | Browser parser/knowledge extraction path exists; validation, large-file handling, imported field-type mapping, complete PDF/CSV portability, and server-side persistence are not end-to-end. JSON import semantics are limited. |
| XLSX import/export and type detection | missing | No XLSX workbook parser/export path or robust type-detection flow found. |
| Trash/restore and base snapshots | missing | Table delete is local; no trash lifecycle or relational base snapshot/restore service found. |
| One-line table/toolbar/shell geometry | partial | Later CSS overrides repair the mobile tab row; earlier 620px rules still conflict. Toolbar controls use mixed 11px/12px fonts and spacing. |
| Add-field popover and field controls | partial | 28 type definitions and an add/edit modal exist. It is a large centered dialog, not the specified anchored popover. In `airtable.css`, `.airtable-field-modal footer button` sets transparent background and outweighs `.airtable-primary`; the submit loses the primary button fill and looks like plain text. |
| 28 field-type registry | partial | `fieldTypes.ts` has 28 identifiers and basic metadata, but not the requested per-type validation/format/parse/convert/filter/sort/renderer/editor registry. Several types have config-only or generic input behavior. There is also a spec count ambiguity: date and date-time as separate labels makes 29; reconcile before coding. |
| Primary field constraints | partial | Type allowlist and non-delete/hide/reorder guards exist in the local grid; schema-level/server enforcement and conversion/dependency safeguards are absent. |
| Stable Field IDs and record values keyed by ID | partial | Migration 0012 stores field UUIDs and JSONB cells keyed by field ID; fields/records UI persistence is wired for basic create/edit, but the complete field registry and mutation coverage remain open. |
| Operation log (`who/what/before/after`), undo/redo, record revision history | partial | Migration 0012 records atomic cell-patch operations and provides undo/redo RPCs. The visible grid shortcuts/buttons still use in-memory history and are not yet connected to those RPCs. |
| Realtime delta sync and optimistic rollback | missing | No realtime base/table record delta path or mutation rollback contract exists for the relational workspace. |
| Dependency graph and cycle detection | missing | Formula/lookup/rollup values have no workspace-wide dependency graph or cycle checks. |
| Fractional row/field ordering | partial | Stable fractional index helpers and position columns/RPC arguments exist; complete reorder persistence and collision/rebalance workflows remain. |
| Virtualized 50,000 × 40 grid and <300 ms saves | missing | Current grid renders rows/fields in the DOM and uses local state/storage; no load/save benchmark at the target. |
| Grid editing, row selection, resize/reorder/pin | partial | Browser grid supports inline editing and several controls; field/row behavior is ad hoc, there is no bidirectional virtualization, range selection/fill-handle fidelity, or 50k × 40 performance proof. |
| Keyboard navigation and clipboard | partial | Undo/redo, search focus, and clipboard handlers exist; not the complete arrow/Tab/Enter/Escape/range/fill workflow, and history is in-memory only. |
| Filters | partial | Flat rules with one global AND/OR selector. No nested groups, relative dates, field-type-specific operators, or server query. |
| Multi-key sort | partial | Multiple local sort rules are implemented; not server-side or validated with large tables. |
| Grouping and summaries | partial | One local group field and basic summaries exist; not multi-level grouping or per-group summary calculations. |
| Row coloring, hide fields, row height, search | partial | Local UI controls exist. Saved state is not consistently persisted per view; search/matching is client-side. |
| Per-view saved settings | partial | A local view snapshot exists for several settings; view lifecycle/permissions/share and complete independent state are incomplete. |
| Grid view | partial | A functioning visual grid for small local/demo data; not a persistent relational grid. |
| Form view inside grid | partial | Local quick-entry form appends to local row state. |
| Kanban | partial | Client-rendered stacks and interaction exist over current rows; no durable backend drag transaction. |
| Calendar | partial | Month grid and local add-on-date behavior exist; date field selection/week mode/drag scheduling are missing. |
| Gallery | fake UI | Card display exists, but cover is decorative CSS rather than a real attachment-backed gallery. |
| Timeline | fake UI | Rows are drawn as simple client-side bars without proper date range or duration semantics. |
| Gantt | fake UI | Cosmetic position/width is derived from row index; no date spans, dependencies, or progress model. |
| Hierarchical List | partial | Local self-link nesting and collapse behavior exist; cross-table stable relation and cycle-safe persisted hierarchy are absent. |
| Map | fake UI | Decorative map background/markers; no geographic source/geocoding or map provider. |
| Forms builder | partial | A selected table's fields can be previewed and a submission creates a destination-table record through the store. Public links, safe public access, richer question configuration, and automation triggers are not implemented. |
| Form creates destination table row | partial | Submission writes `at_records` through the authenticated RPC (or empty offline store) and updates the grid. Live Supabase/public-form execution has not been verified. |
| `form_submitted` automation | missing | No event path from forms to automation runner found. |
| 10-layout interface designer | fake UI | Current interface tab has three static options (inbox, simulator, performance), not a page builder or 10 data-bound layouts. |
| Interface dashboard KPIs/charts | missing | No fabricated KPIs or chart series are displayed; real-record dashboard calculation is not implemented. |
| Interface publish vs access settings | missing | No publish draft state or independent access-control flow found. |
| Airtable automation editor/list | fake UI | `AutomationsTab.tsx` initializes a fixed five-item list; toggles/add create local component state only. The step cards are fixed. |
| Eight workspace automation triggers | missing | Existing P2/P4 automation has other CRM/event types, but no complete table-automation trigger set or form/button event path in the Airtable workspace. |
| Automation actions / conditions / loops / variables | partial | Existing server automation engine and P4 visual workflow exist in separate surfaces. The customer Airtable tab does not wire full action graph/runtime into the 8-trigger workspace. |
| Automation dry-run and run logs | fake UI | Test button uses a timeout then reports success; run history is hard-coded (“4 minutes ago”). |
| Flowchart reuse in current automation tab | missing | Existing `flowchartSync` and P4Studio editor exist separately; the Airtable tab has no working flowchart toggle. |
| Role system / role preview / table and field permissions | missing | Existing org roles are owner/manager/agent/viewer, not requested workspace roles; no field/table-level permission enforcement in grid/Omni. |
| Share base/view/interface | fake UI | Header copy button copies current URL and reports status; no authorization, share-scope, expiration, or access restrictions. |
| Invite by email and password-protected read-only links | missing | No workspace invite or scoped/password share-link service found. |
| Personal API tokens, pagination, rate limits, webhook management/docs | partial | Hono API, rate limiting, and webhook handlers exist for current CRM/commerce integrations; no per-base API token, current-base endpoints, table pagination contract, or customer-facing API explorer. |
| Comments and mentions in record detail | fake UI | Notes are local React state, not durable comments; mentions are text only and do not resolve users or role checks. |
| Revision history/snapshots/restore for base records | partial | `timeMachine.ts` handles blueprint version snapshots and rollback, not grid data snapshots, record diffs, or workspace restore. |
| Omni assistant | missing | Keyword-based success claims and generic record insertion were removed. The panel clearly reports that AI is unavailable; Brain tools, permission scope, and real execution are not implemented. |
| Field Agents | missing | No supported-field agent configuration or generation workflow. |
| Extensions (charts, duplicate merge, pivot, batch update) | partial | Existing duplicate-merger and analytics libraries/screens exist elsewhere; no extension drawer connected to the Airtable base. |
| Integrations | partial | Live server adapters exist for portions of WhatsApp, billing, P4 commerce and webhooks. Airtable automation integration cards just toggle local state. |
| Sync panel / directions / last sync | missing | No workspace view sync drawer/records sync status found. |
| Web API explorer | missing | Hono API endpoints exist, but no current-base table API docs/snippet explorer or personal token workflow. |
| Existing CRM / automations / commerce backend | working | Existing features and PGlite coverage are real within their current product flows; they are not equivalent to the missing relational workspace API. |
| Supabase organization RLS and RPC-only writes | working | Existing migrations apply tenant RLS and security-definer RPC patterns. The new 0011 migration locks down public execution; its focused PGlite test passes. |
| SSRF-safe URL ingestion and webhook verification | working | Server URL fetcher pins DNS-resolved public addresses across requests/redirect validation; webhook signature handling exists with tests. Verify each live provider sandbox before launch. |
| Centralized i18n and lucide-only icons | partial | `lucide-react` is installed and shell/grid/form controls use Lucide icons. Arabic strings remain inline and a repository-wide workspace icon audit is still needed. |

### Field-by-field type status

The registry lists all 28 IDs, but the behaviors below are not server-backed and are not complete enough to count as fully working field types.

| Field type | Status | Current evidence / gap |
|---|---|---|
| Single-line text | partial | Inline text input exists; no server validation/registry conversion contract. |
| Long text | partial | Textarea and rich-text configuration flag; no rich-text editor/AI agent. |
| Number | partial | Numeric editor and precision option; no shared/server schema. |
| Currency | partial | Local formatting and currency option; no persistent base default/minor-unit storage. |
| Percent | partial | Local bar/input display; no full field registry. |
| Date/time | partial | Date or datetime-local input; limited formats and no relative query support. |
| Duration | partial | LTR display/configuration; generic text editor rather than duration parsing/formatting. |
| Email | partial | LTR/mailto rendering and email input; no robust field-level validation policy. |
| Phone | partial | LTR tel/WhatsApp links and text entry; no normalized phone schema. |
| URL | partial | Safe HTTP(S) display/open guard exists; no complete URL field options/validation contract. |
| Single select | partial | Local option list and colored status pill; option lifecycle/reorder/recolor is limited. |
| Multi-select | partial | Local tag display/editor; no complete option semantics or server validation. |
| Checkbox | partial | Click/Space toggle and CSS sizing; browser-local only. |
| Rating | partial | Local star/heart/flag widget; accessibility and persistence are incomplete. |
| Attachment | partial | Prompts for a URL; no upload, storage, preview, or secure asset lifecycle. |
| Barcode | partial | Stores/displays typed string; no scanner. |
| User | fake UI | Displays “تعيين مستخدم”/text; no collaborator picker or identity binding. |
| Button | partial | Opens safe URL or record drawer; automation action is not wired. |
| Formula | partial | Safe AST exists, but formula set is substantially smaller than spec and only local. |
| Autonumber | partial | Local counter/local row index, not server-atomic or monotonic across collaborators. |
| Created time | partial | Client timestamp fallback; not immutable server timestamp. |
| Created by | fake UI | Defaults to “أنت”; no authenticated collaborator reference. |
| Last modified time | partial | Local update timestamp; no authoritative server value. |
| Last modified by | fake UI | Defaults to “أنت”; no authenticated actor reference. |
| Linked record | partial | Local links and picker-like values exist; no cross-table atomic/bidirectional mirror persistence. |
| Lookup | partial | Local linked-row projection; no dependency invalidation or server query. |
| Count | partial | Local count of linked rows; not durable/cross-user. |
| Rollup | partial | Local SUM/AVG/MIN/MAX/COUNT/CONCAT; no safe configurable expression, graph, or server calculation. |

## Demo, mock, sample, and fabricated data

Current disposition for the customer workspace at `/`; test fixtures remain under `tests/`:

1. `AirtableShell.tsx` and `DataGridView.tsx`: customer workspaces now bootstrap with no tables or rows. Legacy sample table labels are not rendered as workspace data.
2. `InterfacesTab.tsx`: fabricated KPI numbers/charts and prefilled chat transcripts were removed; empty states are shown until there is real data.
3. `AssistantDrawer.tsx`: keyword success claims and generic fake record creation were removed; the panel reports that AI is unavailable.
4. `AutomationsTab.tsx`: its fixed automation examples, synthetic run success/history, and local-only integration toggles remain placeholders. This is a known later-phase blocker, not live automation behavior.
5. `useCommandSystem.ts`, `P2Views.tsx`, `P3Views.tsx`, and `P4StudioViews.tsx`: older CRM/operator preview branches still contain demo content and are outside the `/` Airtable workspace data surface; do not treat them as real workspace records or KPIs.
6. `tests/**`: fixture/sample data is expected and should remain test-only.

## Visible bugs and UX risks

- CSS at `airtable.css` has several successive definitions of the same topbar/table/toolbar/grid rules. The original mobile media rule moves tabs to grid row 2 and changes the header to 88px; later rules attempt to reset it to one 48px row. Keep one authoritative responsive shell rule rather than depending on cascade order.
- Table-tab dropdown chevrons appear after every table name and are visually read as stray scroll arrows; distinguish them from actual scroll controls and reduce repetitive visual noise. No separate scroll-arrow button was found in the current table-tab markup.
- Toolbar typography is inconsistent: base toolbar and action styles mix 11px and 12px; controls do not share one tokenized type scale.
- Add-field submit loses its visual primary-button fill because `.airtable-field-modal footer button` sets `background: transparent` and is more specific than `.airtable-primary`.
- Emoji/Unicode glyphs are used as icons in the shell, table/grid, field registry, and flowchart. This violates the requested consistent iconography and has alignment/accessibility issues.
- Add-field uses a centered, scroll-heavy modal rather than an anchored popover. Field catalog icons are textual glyphs, not an icon set.
- The grid renders fake starter data in preview; this contradicts clean-empty workspace requirements and invalidates “empty state” product validation.
- Several visually interactive controls do not cause backend effects (integration connect, workflow toggles, automation test/history, share link, assistant answers, notes/comments).
- Field-level errors: attachment/user/button/lookup/rollup are not full data-type implementations; the formula engine currently supports only `IF`, `CONCAT`, `SUM`, `AVG`, `ROUND`, `MIN`, `MAX`, and `DAYS_SINCE`, short of the specification.
- `airtable.css` uses viewport-calculated heights in several nested panels and contains override layering; do not trust a single screenshot as proof of all breakpoint layout behavior.
- Current UI tests assert rendered labels and demo values. They do not prove role security, backend persistence, empty workspace behavior, or interface/automation execution.

## Keep / refactor / replace recommendations

**Keep:** Hono + Supabase; existing RLS/RPC security model; Zod; PGlite migration tests; SSRF-pinned URL fetcher; WhatsApp, billing, commerce, Trigger.dev, E2B/local-simulation adapters; safe formula AST as a base for expansion; `flowchartSync`; `duplicateMerger`; blueprint `timeMachine`; current admin route and existing tests.

**Refactor (after approval):** Airtable shell CSS into a single responsive layout source; move strings to i18n; replace glyph icons with `lucide-react` after license check; split `DataGridView.tsx` into focused modules; replace demo defaults with clean empty-state behavior; extract a complete typed field registry; separate CRM records from base/table records; wire forms/interfaces/automations to server APIs; centralize permission evaluation and persistence.

**Replace (only after approved phase plan):** localStorage as source of truth for multi-user base/table data; hard-coded KPI/dashboard/chat/automation run content; timeout-based fake automation success; keyword-success Omni mutations; decorative map/gallery/timeline/Gantt data. Keep localStorage only for harmless preferences or explicitly offline cache, not tenant canonical data.

## Phase 1 plan and acceptance tests

Phase 0 and the Batch 1 (Phases 1–3) scope were approved. Acceptance results below are based on the current test and Chromium runs; live Supabase verification is the remaining environment-dependent check.

1. **Schema/identity:** add workspace/base/table/field/record/view definitions with stable IDs, `organization_id`, field schemas, JSONB values keyed by field ID, fractional order keys, timestamps, and audit/operation references. Tenant tables enable and force RLS. Add authorized security-definer RPCs with `SET search_path = public`; no client direct-write policies.
2. **API contracts:** define shared Zod schemas for create/list/update/archive operations. Enforce organization and roles in RPC/API; reject unauthorized or invalid field mutations.
3. **Empty bootstrap:** remove product seed rows/default populated tables for new workspaces. Create the minimum empty workspace/base only; first table is explicit user action. Keep fixtures under tests only.
4. **UI persistence:** list real bases/tables, create/rename a table, add/edit a field, create/update a record via the API, reload and verify all IDs/types/order/values remain intact. Display loading, empty, and recoverable error states.
5. **Operation safety:** record before/after operation metadata and actor; reject cross-organization reads/writes. Do not add undo UI until the operation contract is stable.

Acceptance:

- PGlite: RLS enabled and forced for each new tenant table; cross-organization read/write denied; direct client insert/update/delete denied; RPC allow/deny tests for every role; audit contains actor and mutation details.
- Unit/API: stable field ID survives rename; field removal does not rewrite other record values; create/update preserves arbitrary JSON values; invalid field/value and missing auth rejected.
- UI/Playwright: brand and RTL empty workspace; zero customer/sample records and zero fabricated KPIs; create empty base/table/field/record; reload browser and verify data is server-persisted; error/loading/empty states; keyboard/accessibility smoke tests.
- Visual gate at 1366×768 and 1920×1080 in dark and light modes: one horizontal header, no overlap/clipping, RTL alignment.
- No server-only imports, environment secrets, or credentials in built `dist/`; `typecheck`, `lint` with zero warnings, full tests, build, and `git diff --check` pass.

## Current progress

- **Done:** Phase 0 audit and approval; Batch 1 phases 1-3; migration `202612310012_airtable_core_engine.sql`, Hono snapshot/mutation routes, shared Zod contracts, offline/remote store, fractional-index helpers, and PGlite/API coverage. Fresh customer workspaces and bases start empty. Core table/field/record changes and per-view settings survive reload; operation-backed undo/redo is covered for remote RPC batches and offline snapshots.
- **Done / verified:** `npm run typecheck`, `npm run lint` (zero warnings), `npm test -- --maxWorkers=4` (46 files, 384 tests), `npm run build`, `git diff --check`, and the server-only bundle scan passed. `node scripts/verify-ui.mjs` passed in Chromium for the empty base, anchored field popover, table/field/record operations, undo/redo, per-view filter and row-height reload persistence, admin route, and RTL dark/light layouts at 1366×768 and 1920×1080. All six current QA screenshots were visually inspected.
- **Known environment-dependent verification:** Live Supabase persistence has not been tested against a configured project. Apply migrations `202612300011_lockdown_security_definer_rpcs.sql` and `202612310012_airtable_core_engine.sql` in the Supabase SQL Editor, then verify the authenticated API against that project.
- **Out of scope:** Public form links and `form_submitted` automation, full Interfaces/Automations, granular permissions, and AI are not part of this Batch 1 completion. Existing P2/P4 preview behavior outside the customer workspace was not changed. `tmp-qa/` is generated Chromium output and must not be staged.
- **Next:** Batch 2+ requires explicit approval; complete the live Supabase migration and persistence check when project credentials/environment are available.

## Batch 2 completion

- **Approved scope:** Phase 4 relations/formulas and Phase 5 additional views only. Batch 3 (Phases 6-10) remains out of scope.
- **Phase 4 done:** migration 0013, two-way/self linked-record RPC mirroring, stable-ID formula AST, 30 formula functions, dependency graph/cycle detection, lookup/count/rollup registry integration, record picker, and formula field UI autocomplete are implemented.
- **Phase 5 done:** real-record Kanban, Calendar, Gallery, Timeline, Gantt, hierarchical List, and Map surfaces now exist with missing-field states and persisted view settings. Gallery attachments, Calendar date fields, and Map coordinate parsing use real field values.
- **Verified:** `npm run typecheck`, `npm run lint` (zero warnings), `npm test -- --maxWorkers=4` (49 files, 396 tests), `npm run build`, `git diff --check`, and Playwright Chromium passed at 1366×768 and 1920×1080 in RTL Dark and Light modes.
- **Pending live verification:** Apply migrations `0011`, `0012`, and `0013` in Supabase SQL Editor and verify live authenticated RPC persistence. PGlite relation, formula, RLS, and undo/redo tests pass locally.

## Batch 3-A completion

- **Phase 6:** Migration `202701010014_airtable_p6_p7_p8.sql` adds forms, base/table/field permissions, invites, view shares, snapshots, comments, automations, and automation runs with forced RLS and RPC-only writes. Public form submission, honeypot, rate limiting, and SHA-256 share-token lookup are wired through Hono. CSV/XLSX import helpers use MIT-licensed `papaparse` and `exceljs`, and CSV export respects active visible fields.
- **Phase 7:** Realtime delta merge/optimistic patch helpers, record comments, mention-ready text, operation-backed revision history, trash restore, and snapshot RPC/UI entry points are implemented.
- **Phase 8:** Eight trigger types and eight action types are represented in a real configurable automation UI. Trigger.dev `atAutomationTask` uses bounded loops, variable substitution, and loop-origin protection; HTTP requests reuse DNS-pinned custom API handling.
- **Verified locally:** `npm run typecheck`, `npm run lint` (zero warnings), `npm test -- --maxWorkers=4` (51 files, 403 tests), `npm run build`, `git diff --check`, and Playwright Chromium RTL Dark/Light at 1366×768 and 1920×1080 pass.
- **Known pending environment gate:** Live Supabase testing remains pending until migrations `0011`–`0014` are applied in the Supabase SQL Editor. Temporary QA screenshots were inspected and removed.

## UI redesign Step 3 completion

- **Done:** Rebuilt the anchored 320px Add-Field picker/configuration flow; applied shared Radix UI primitives and empty states across the remaining workspace views, automation, interfaces, forms, assistant, and dialogs. The field picker uses one vertical scroller and does not allow horizontal overflow.
- **Verified:** `npm run typecheck`, `npm run lint` (zero warnings), `npm test -- --maxWorkers=4` (57 files, 420 tests), `npm run build`, and `git diff --check` passed. Production Chromium QA passed field creation and reload, record editing/details, column menu, workspace tabs and controls, empty Dashboard/Kanban publishing, API Docs, Assistant, Share, and dark/light layouts at 1366×768 and 1920×1080. Screenshots were inspected; temporary QA images are removed before commit.
- **Known QA observation:** Undo immediately after `createTable` remains a known issue to investigate; it was not changed as part of the UI-only Step 3 scope.
- **Scope boundary:** No database schema, API, or business-rule changes were made for this redesign step. Live Supabase-dependent features remain subject to the Batch 3-B environment gate below.

## Customer flagship journey at `/`

- **Done:** `/` now opens a calm centered chat and uses the existing Command Brain to ask only missing business facts, including Arabic dialect. Building runs the local/sandbox and 10-persona guardrail engines while showing only plain-Arabic progress and readiness.
- **Done:** The ready trial uses a 38/62 chat-and-workspace split with exactly three tabs: simulator, CRM, and WhatsApp. Trial data starts empty; a CRM record appears only after a real simulator interaction.
- **Done:** Persistent chat edits route through the existing chat editor/time-machine logic and re-run the local lab. The subscription dialog exposes existing Creem, Polar, and Whop providers plus InstaPay, Payoneer, and bank-transfer manual payment paths.
- **Preserved:** `/#/admin` remains untouched. The complete Airtable workspace remains accessible through the quiet “فتح لوحة البيانات الكاملة” toggle.
- **Verified:** Full Chromium QA exercised the chat interview, build progress, simulator, CRM update, WhatsApp form, subscription dialog, and full-workspace toggle at 1366×768 and 1920×1080 in dark/light modes.

## Batch 3-B (Phases 9-10) — IN PROGRESS

- **Phase 9 progress:** Added the P9/P10 migration, forced tenant RLS, RPC-backed interface drafts/publishing, role-filtered visibility, all ten layout choices, live-record list/gallery/kanban/calendar/timeline/review/overview/dashboard rendering, page search/filter, and configurable create/open/navigate/automation buttons. Empty tables render empty states, not fabricated metrics. The Chromium script now creates and publishes empty Dashboard and Kanban interfaces and checks the empty state, absence of fake KPIs, and role selection.
- **Phase 10 progress:** Added hashed one-time personal tokens, paginated REST routes, webhook signing and DNS-pinned delivery/retry handling, API docs/token/webhook UI, and Omni preview/apply/undo foundation. Field Agent execution and mandatory estimate/confirm UX are not implemented yet; several requested end-to-end Phase 10 tests and interactive browser flows remain open.
- **Security follow-up:** Field Agent run RPC now requires editor-or-higher base access, a supported matching field/action, and field edit permission; focused PGlite coverage was added. This does not constitute a complete Field Agent feature.
- **Verification so far:** Typecheck and lint pass; all 413 tests pass across 54 files; production build passes with the large-chunk advisory; `git diff --check` passes. Chromium verifies the empty Dashboard/Kanban publish workflow and existing RTL Dark/Light layouts at 1366×768 and 1920×1080 with no console errors. The generated QA screenshots were deleted. No server-only keys/modules were found in `dist/`.
- **Release blockers:** Complete Field Agents with server-side Smart Model Router, metering, budget guardrails and dry-run behavior; finish missing P9/P10 workflow tests and Playwright acceptance; re-run all gates and update this status only when they pass. Do not commit/push as a completed Batch 3-B release yet.
