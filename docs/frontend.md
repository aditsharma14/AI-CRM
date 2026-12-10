# Frontend design system

How the UI is built: tokens, the component kit, the responsive shell, and the rules a new page follows. Conventions for
tests and forms are in [conventions.md](conventions.md#frontend-tests); the bundle numbers are in
[bench/frontend.md](../bench/frontend.md#design-system-and-responsive-shell).

## Tokens

Every color, space, radius, size, shadow, layer and duration is a CSS variable in
[tokens.css](../frontend/src/styles/tokens.css). `:root` is the light theme and `.dark` the dark one (the inline script
in `index.html` toggles the class). [tailwind.config.js](../frontend/tailwind.config.js) maps them to class names, so a
class names a *role* and the theme decides the value:

```jsx
<p className="text-muted">          {/* not text-slate-500, not dark:text-... */}
<div className="bg-card border border-border rounded-lg p-4 shadow-soft z-popover">
```

- **Colors** are RGB channels (`--c-muted: 71 85 105`) so Tailwind alpha works (`bg-text/5`, `bg-danger/10`).
  `primary`, `accent`, `success`, `warning` and `danger` each have a `-fg` (the text color *on* a solid fill of that
  color). `text` flips with the theme, so `hover:bg-text/5` is a light overlay on dark and a dark one on light.
- **No `dark:` variant and no `*-dark` color anywhere.** Both are gone from the config; a test
  ([no-legacy-dark.test.js](../frontend/src/lib/no-legacy-dark.test.js)) fails if one comes back.
- **Z-index** is a scale (`z-sticky`, `z-header`, `z-overlay`, `z-popover`, `z-toast`), never a number.
- **Reduced motion:** `prefers-reduced-motion` zeroes the `--duration-*` variables, and entrance animations use
  `motion-safe:`.
- **Contrast** ([tokens.test.js](../frontend/src/lib/tokens.test.js), 84 checks, both themes): body and muted text,
  every status color as text on card and background, white (or dark) text on each solid fill, each status color on its
  own 10% tint (the chips), a non-text border at 3:1 on the surface and the focus ring at 3:1. Change a token and this
  test says which pair fell below AA.

### AA values that differ from the old palette

| Token | Old | Now | Contrast on white (old → now) |
|---|---|---|---|
| muted | `#64748B` | `71 85 105` | 4.76 → 7.58 |
| primary | `#0D9488` | `15 118 110` | 3.74 → 5.47 |
| success | `#16A34A` | `20 115 55` | 3.30 → 5.94 |
| warning | `#D97706` | `161 72 8` | 3.19 → 6.09 |
| danger | `#DC2626` | `197 30 30` | 4.83 → 5.87 |
| accent | `#8B5CF6` | `124 58 237` | 4.23 → 5.70 |

Success and warning are darker than the first proposal (`#15803D`, `#B45309`: 5.02 on white): those passed on white
but the 10% tint behind a status chip dropped them under 4.5, so the final values clear 4.99 or more on every tint.
Teal stays the brand.

## Breakpoints and the shell

Tailwind's defaults: `sm` 640, `md` 768, `lg` 1024. [AppLayout.jsx](../frontend/src/layouts/AppLayout.jsx):

| Width | Navigation |
|---|---|
| below `md` | a menu button opens a left **drawer** (focus trapped, Escape and a link both close it, focus returns to the button) |
| `md` | an **icon rail** |
| `lg` and up | the full sidebar, collapsible; the choice is remembered across reloads |

The header is sticky. Below `sm` the search is an icon that opens the palette full width. `useMediaQuery(query,
fallback)` ([lib/useMediaQuery.js](../frontend/src/lib/useMediaQuery.js)) is for the few cases CSS can't do (a table or
cards); everything else is `sm:`/`md:` classes.

## The kit: `components/ui/`

Button, Input, Textarea, Select, Checkbox, Switch, Badge, Avatar, Skeleton, EmptyState, Card/StatCard, PageHeader,
Loader, Dialog/ConfirmDialog, Drawer, DropdownMenu, Popover, Combobox, Tabs, Tooltip, Toast. Each has a `*.test.jsx`.
[ui.jsx](../frontend/src/components/ui.jsx) still re-exports them, and `Modal` and `Toast` are thin wrappers.

- **Radix** (free, MIT) underneath Dialog, Drawer, DropdownMenu, Popover, Tabs, Tooltip and Toast, for focus handling and
  ARIA. Select, Checkbox, Switch (`role="switch"`, `aria-checked`) and Avatar are plain markup: a native `<select>` is
  the best control on a phone. Combobox is a Radix Popover with its own listbox (arrows, Home/End, Enter, Escape,
  `aria-activedescendant`, all tested).
- **An icon-only `Button` needs an `aria-label`.** Without one it logs `console.error("[a11y] …")`: in a test that fails
  the test ([tests/setup.js](../frontend/tests/setup.js)), in development it is visible, in production it never throws.
- **Dialogs are full screen below `sm`** (a sheet), centered from `sm`. Radix only returns focus to its own trigger, so
  `useReturnFocus` restores it for dialogs opened from a menu or a row.

### Two chunks, one rule

[vite.config.js](../frontend/vite.config.js) puts the kit in two chunks:

- **`ui-base`**: the Radix-free primitives (Button, Badge, Card, PageHeader, Select, …). Pages share it, so it loads
  with the first render.
- **`ui-radix`**: Radix and its helpers (about 107 kB, 34 kB gzip). **Lazy**: it loads on idle after the first paint
  (`requestIdleCallback`, with a `setTimeout` fallback) and early on `pointerenter`/`touchstart`/`focus` of the menu
  button and the profile and notification triggers ([preloadOverlays.js](../frontend/src/layouts/preloadOverlays.js)),
  so an overlay is normally ready by the first click, and a test pins that.

**The rule:** code the entry chunk reaches (the shell, `hooks.js`, `api/`) imports a specific file
(`components/ui/Button.jsx`), never the `ui.jsx` barrel and never Radix directly. The barrel pulls every Radix package
into the first load. Pages (lazy) may import any file; they use specific ones too, so the chunking stays predictable.

## Lists: `DataTable`

[DataTable.jsx](../frontend/src/components/DataTable.jsx) is a table from `md` up and a list of cards below it.

```jsx
<DataTable
  columns={[
    { key: 'name', header: 'Name', primary: true },   // the card's title
    { key: 'email', header: 'Email' },                // key fields: the next three, or flag with mobile: true/false
    { key: 'status', header: '', render: ... },       // no header: the card's leading control (a checkbox)
  ]}
  onRowClick={openEdit}
  rowActionLabel="Edit"                               // the card's menu item (default "Open")
  rowActions={(row) => [{ label, onSelect, danger }]} // or a custom menu
  emptyTitle="No contacts yet"
  emptyAction={<Button onClick={openCreate}>Create your first contact</Button>}
/>
```

The table has a sticky header and first column; loading shows skeleton rows, not a spinner. A card's menu is a real
button (`Actions for <title>`), so a row is reachable from the keyboard on a phone too. Cursor and page pagers are
unchanged.

## Pages: the checklist

1. **`<PageHeader title actions />`** is the one h1; the primary action sits beside it and wraps under it on a phone.
2. **Forms stack** below `sm` (`flex-col sm:flex-row`); inputs are full width on a phone, capped with `sm:max-w-*`.
3. **Anything that can be wider than 360 px scrolls inside its own card** (`overflow-x-auto`, focusable with
   `tabIndex={0}` and a labelled region), never the page. A grid of columns uses `minmax(0,1fr)`, so a long title
   can't widen it.
4. **Tap targets are 44 px below `md`** (the `--touch-target` token, Tailwind `h-touch w-touch min-h-touch`), and the
   old, tighter size from `md` up: `min-h-touch md:min-h-9`, never a bare `h-10`. The kit does it (Button, Input,
   Select, Textarea, Tabs, menu items, combobox options, the shell's icon buttons), so a page that uses the kit gets it.
   A plain `<button>` needs the same two classes; a row's icon button is a `RowIconButton` (44 px on a phone, 32 px from
   `md`). An icon button gets padding, not a bigger icon. See [Touch targets](#touch-targets).
5. **Permission hiding is unchanged:** `can()` and `canModifyRecord` hide controls; the backend still decides.
6. **An empty list offers the first record** (`emptyAction`), and an error shows `ErrorAlert` with Retry, never an
   empty state.

## The pipeline board

`PipelinePage` shows a Kanban board from md up (a table below, and behind the List toggle). Data: `GET /deals/board` (per-stage
totals per currency and the top 20 cards; owner filter). Dragging uses `@dnd-kit/core` (own `dnd` chunk, lazy with the board; the entry
bundle is unchanged). A move calls the atomic move-stage endpoint with an Idempotency-Key; `useBoard` updates the cache first (card and
both column totals) and restores the snapshot on error, with a toast on 409/403. Won/lost columns accept drops like any other.
Keyboard: Space lifts, arrows move between columns, Space drops, Escape cancels; each step is announced. Tests: `boardModel.test.js`,
`useBoard.test.jsx`, `PipelineBoard.test.jsx`, `e2e/pipeline-board.spec.js`.

## Component workshop (Ladle)

`npm run ladle` in `frontend/` serves the workshop on :61000; `npm run ladle:build` writes the static site to
`dist-ladle/` (git-ignored), and CI builds it in the `frontend` job. Each component in `components/ui/` has a
`*.stories.jsx` beside it with its variants and states (47 stories). The toolbar switches **light and dark** (the
[provider](../frontend/.ladle/components.jsx) maps Ladle's theme onto the `.dark` class the tokens use) and the
**width**: 360 (phone), 768, 1280. Overlays (dialog, drawer, menu, popover) have stories that start open.
[stories.test.jsx](../frontend/src/components/ui/stories.test.jsx) fails if a component has no stories file and renders
every story in both themes. Ladle runs its own Vite and React plugin ([.ladle/vite.config.mjs](../frontend/.ladle/vite.config.mjs)):
adding the app's `@vitejs/plugin-react` there breaks JSX ("React is not defined").

## Forms

Every form schema is in [src/schemas/](../frontend/src/schemas/) (`auth`, `leads`, `crm`, `deals`, `activities`, `org`),
built from [fragments.js](../frontend/src/schemas/fragments.js), and a page imports it: no `z.object` in a page. Forms use
React Hook Form with `zodResolver`, including the note box, the team form and the stage-name editor (its Save shows
only once a label has changed; a failed save keeps what was typed). Two rules from the backend: free text keeps `''` (so
clearing a field in an edit really clears it), a field with a format (email, phone, date, id, enum) treats `''` as
omitted. [parity.test.js](../frontend/src/schemas/parity.test.js) runs the same inputs through these and the backend's
schemas ([conventions](conventions.md#frontend-tests)).

## Touch targets

Below `md` every button, link and form control is at least 44 x 44 px. Two Playwright specs measure it in the browser at
360 px, through [e2e-support/touch-targets.mjs](../frontend/e2e-support/touch-targets.mjs):

- [e2e-demo/touch-targets.spec.js](../frontend/e2e-demo/touch-targets.spec.js): the demo as a manager (it has data on every
  page): signed out, login, the seven pages, the drawer, the search palette, the account menu, the notifications, a row's
  actions menu, each "New ..." dialog, a lead's page and the four Settings tabs.
- [e2e/touch-targets.spec.js](../frontend/e2e/touch-targets.spec.js): the Settings rows only an owner gets (remove a
  member, delete team, delete template) on the real stack. The second member is planted through the e2e server's control
  port (`POST /seed-member`, [e2e-server.js](../backend/scripts/e2e-server.js)): with email on, the API returns no
  invite link to accept.

A control below 44 px fails the run, listed by page and size. The only exception is `EXCEPTIONS` in the support file:
**a link inside a sentence** (WCAG 2.5.8 exempts it; raising it would break the line), for example "Don't have an
account? Sign up" on the login page. An exception no run used fails too, so the list can't go stale. The spec measures
under reduced motion, because overlays scale in and a 44 px box reads 43 mid-animation. Desktop is not checked on purpose.

## Chat

`/chat` is one lazy chunk (`frontend/src/features/chat/ChatPage.jsx`, 15 kB, 5.7 kB gzip); the entry only gained its route
and the nav link. It uses the kit (Button, Textarea, Drawer, ConfirmDialog, EmptyState) and tokens, so light and dark need
nothing of their own, and every control is 44 px below `md`. The nav item shows for roles with `ai:use`; the page says so
when the workspace has AI off.

- **Streaming** is `fetch` + `ReadableStream` ([ADR 0019](adr/0019-chat-ui-reads-the-stream-with-fetch.md)), read by
  `frontend/src/api/chatStream.js::streamChat` and driven by `frontend/src/features/chat/useChat.js::useChat`. A message
  ends complete, stopped or failed; the text that arrived is always kept. Leaving the page aborts the read.
- **Answers are plain text**, never Markdown. **Stop** aborts; **Try again** asks the last question once more (a 429 shows
  the server's `Retry-After` as "about N minutes" and holds the button until it passes); **Copy answer** copies the text.
- **"I don't know"** (`answered: false`) has its own dashed, muted style and the label "Not found in your records".
- **Sources** are chips. Only the five record types the server cites get one; a lead's chip opens `/leads/:id`; a deal,
  contact or company opens its list with that record's own edit dialog open (`?open=<id>`, read by
  `frontend/src/hooks.js::useOpenFromUrl`, which drops the parameter again); a note has no link. A record deleted since the
  answer shows "record no longer exists" instead of a link (the server marks it `gone` when the thread is read).
- **Threads:** the list is cursor-paged ("Show more"), opening one loads its messages, deleting asks first and removes it
  from the list at once (back if the call fails). A new thread is titled from its first question. Below `md` the list is a drawer.
- **Feedback:** thumbs up or down on a finished answer, saved at once; the same thumb again takes it back; a thumbs down
  offers a note. Stored as an eval case ([ADR 0020](adr/0020-chat-feedback-is-an-eval-case-that-dies-with-its-thread.md)).
- **Accessibility:** one polite `role="status"` line says "Answering…" and then holds the finished answer once; the
  streamed text is not a live region, so a screen reader does not read every token. The caret blinks only under
  `motion-safe`. Enter sends, Shift+Enter adds a line; the composer keeps focus, and New chat and a deleted thread move
  focus to the composer or the New chat button. axe runs in [chat.spec.js](../frontend/e2e/chat.spec.js) on the whole page, shell included.
- **Tests:** [ChatPage.test.jsx](../frontend/src/features/chat/ChatPage.test.jsx) (streams through the real fetch reader on
  MSW), [chatStream.test.js](../frontend/src/api/chatStream.test.js), the demo's [chat.test.js](../frontend/src/demo/chat.test.js),
  and e2e on the real stack (the fake provider answers in milliseconds, so Stop there is a race; the deterministic Stop test is the component one).
- **Demo:** [chat.js](../frontend/src/demo/chat.js) streams a canned answer built from the seed records (a question that
  matches nothing is refused). Frame shapes are in [contracts/chat-stream.json](../contracts/chat-stream.json), checked
  against the real stream and the demo.

## Tests

- Overflow at 360, 768 and 1280, the drawer (open, focus trap, close), the rail and the collapse:
  [e2e/responsive.spec.js](../frontend/e2e/responsive.spec.js); the demo at 360:
  [e2e-demo/responsive.spec.js](../frontend/e2e-demo/responsive.spec.js); touch targets: [above](#touch-targets); visual regression of the demo
  (62 screenshots, Linux baselines): [ci.md](ci.md#visual-regression).
- Per page group, a `*-responsive.test.jsx` (cards below `md`, the first-record action, the h1). jsdom has no layout, so
  a phone is `window.matchMedia` answering "no match" (see `narrow()` in
  [crm-responsive.test.jsx](../frontend/src/features/crm-responsive.test.jsx)).
- Radix changes what a query sees: a modal hides the page behind it (`{ hidden: true }`), a menu's trigger is hidden
  while it is open, tabs are `role="tab"`, and a toast announces through a transient status region (use
  [tests/toast.js](../frontend/tests/toast.js), which reads the "Notifications" region).
- Radix needs a few jsdom stand-ins (`ResizeObserver`, pointer capture, `scrollIntoView`), in `tests/setup.js`.
