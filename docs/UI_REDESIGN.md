# UI Redesign Brief

- Goal: a calm, modern, icon-led interface (currently feels like heavy enterprise software). Visual & interaction work ONLY — do NOT change data, API, or business logic (except bug 7 in Step 2).
- Bugs to fix (in Step 2 & 3):
  1. White scroll arrows in the table tabs bar (fix overflow, set `color-scheme: dark` in dark mode, style all scrollbars thin).
  2. Icons sit above labels (`+ إضافة جدول`, `+ إضافة صف`, view name chevron). Buttons must be `inline-flex; align-items: center; gap: 6px; white-space: nowrap;`.
  3. `"متوسط"` (row height) is much larger than neighbours — all toolbar items share one exact font/height.
  4. Add-field dialog: cramped 4-column scrolling grid cut in half.
  5. Merge row number, checkbox, and expand into ONE column (number by default; checkbox + expand on hover/focus/selected).
  6. Remove the duplicate floating bottom-left bar (`+ صف` / `+ إضافة حقل`).
  7. A new table has no fields — ALWAYS create a primary text field `"الاسم"` that cannot be deleted/hidden/moved.
- Design tokens (ONLY use these):
  - Dark: bg `#070B16`, surface `#0E1530`, raised `#141D3D`, border `#1E2A4A`, text `#E6ECF8`, muted `#8C9AB8`, accent `#14D3FF`. Provide a matching clean Light set.
  - Font: `IBM Plex Sans Arabic`. Sizes ONLY `12, 13, 14, 16, 20` px (UI default `13px`).
  - Spacing: `4px` steps. Control height: `32px`. Radius: `6px` controls, `10px` popovers & dialogs.
  - Icons: `lucide-react` ONLY, `16px`, stroke `1.75`.
- Shared components (build once, use everywhere — using **Radix UI** MIT primitives with `dir="rtl"`):
  - `Button` (`primary` filled accent, `secondary` bordered, `ghost` — only one primary per area).
  - `IconButton` (`32×32`, always with Arabic tooltip and `aria-label`).
  - `ToolbarButton` (icon + short label; active tinted + count; icon-only below `1100px`).
  - `Popover`, `Menu`, `Dialog`, `Tabs`, `SearchInput`, `EmptyState`.
  - States for every control: `default`, `hover`, `active`, `focus-visible`, `disabled`, `loading`.
- Layout (for Step 2 & 3):
  - Top bar `48px` (base name, section tabs, undo/redo/theme/settings as `IconButton`s; assistant & share keep labels).
  - Table tabs `40px` (tabs + `+` `IconButton`).
  - View toolbar `44px` ONE row (sidebar toggle, view icon + name + chevron; hide fields `eye-off`, filter `list-filter`, group `layers`, sort `arrow-up-down`, color `paint-bucket`, row height icon-only, search icon that expands).
  - Views sidebar `240px`, collapsible, items `32px`.
  - Add-field: `320px` popover anchored to `+` column — Step 1: search + vertical list (icon + name) grouped by text/numbers/choices/dates/contact/advanced with ONE scroll; Step 2: name, type options, collapsed description & default, create button.
- Do NOT use gradients, glows, emojis, borders around every item, new colors, or decorative animations.

## Execution status

- **Step 1:** Complete and visually approved.
- **Step 2:** Complete, including the primary `"الاسم"` field and workspace polish. Typecheck, lint, tests, build, and interactive Chromium QA passed.
- **Step 3:** Complete. The anchored 320px field picker/configuration flow, shared menus/dialogs, and clean empty states are implemented across the remaining workspace screens. Chromium QA covered field creation and reload, column menu, record details, assistant, share, API docs, interfaces, and dark/light layouts at 1366×768 and 1920×1080.

### STEP 1

1. Install needed **MIT-licensed** Radix UI packages (`@radix-ui/react-popover`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-dialog`, `@radix-ui/react-tabs`, `@radix-ui/react-tooltip` — verify licenses).
2. Add the exact design tokens (Dark + matching crisp Light), `color-scheme: dark`, thin styled scrollbars, and `IBM Plex Sans Arabic` font scale (`12/13/14/16/20px`, default `13px`) in our tokens stylesheet.
3. Build the clean shared UI components under `src/components/ui/` with `lucide-react` (`16px`, stroke `1.75`), `dir="rtl"`, and all 6 interactive states (`default`, `hover`, `active`, `focus-visible`, `disabled`, `loading`) — zero gradients, zero glows, zero decorative animations!
4. Create a clean **`/#/ui-preview`** showcase route displaying EVERY component in ALL states across **Dark and Light mode** (with a theme toggle at top, zero mock business data!).
5. Run `npm run typecheck`, `npm run lint` (0 warnings), `npm test -- --maxWorkers=4`, and `npm run build`.
6. Capture **Playwright Chromium screenshots** of `/#/ui-preview` at **`1366×768`** and **`1920×1080`** (Dark AND Light!), open and inspect them, fix any overlap/wrapping/clipping/alignment issue, and save paths cleanly. Stop all temporary servers.
7. **STOP after Step 1** and report in Arabic (do NOT start Step 2 yet, do NOT push yet!).
