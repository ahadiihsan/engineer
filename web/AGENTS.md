# ecplane design system

All UI is built from our own design system in `ds/`. There is no other component library in this project.

## Components first

- Before hand-building any control, look in `ds/` and use what is there: `Button`, `IconButton`, `ButtonGroup`, `Segmented`, `Switch`, `TextField`, `SearchField`, `Select`, `Menu`, `Popover`, `Tooltip`, `Dialog` (and `DialogFrame` with its header, body and footer), `Tabs`, `Table`, `Tag`, `Status`, `Notice`, `EmptyState`, `Skeleton`, `Spinner`, `Meter`, and the navigation in `ds/navigation/`.
- Missing a part? Add it to `ds/` with a story in `ds/stories/` and a test, then use it. A part that only one feature needs lives with that feature, built on `react-aria-components` and our tokens.
- Import through the `@/` alias: `import { Button } from "@/ds/Button"`.

## Colour, type, shape

- Colours, text styles, corners and shadows come from `ds/theme.css`. Tailwind's own palette is switched off (`ds/no-default-palette.css`), so a colour from outside the system does not render.
- The system is black and white. `ink` is for text, the main action (one `primary` button per view) and what is selected; `ink-soft` for secondary text; `surface` and `ground` for panels and the page; `line` and `line-strong` for borders. A row under the pointer is a tint of ink (`bg-ink/6`).
- Show a state with `Status` or `StatusMark`, which use shape. Do not add colours for states. `fail` is only for failures and deleting.
- Text: `text-display`, `text-title`, `text-heading`, `text-body`, `text-label`, `text-compact`, `text-caption`, `text-micro`. Each sets size, line height and weight together; do not rebuild type from `text-sm font-medium`.
- Corners: `rounded-control` (8), `rounded-card` (12), `rounded-panel` (16), `rounded-shell` (24). A rounded box inside another uses the smaller one.
- Depth: `shadow-rest`, `shadow-lift`, `shadow-float`, `shadow-modal`. The dark theme redraws them through `--depth-*`.
- Stay on Tailwind's spacing scale and prefer `gap` over per-child margins.

## Motion

- Moves sit behind `motion-safe:`. Never `transition-all`: name the properties that change.
- Entering is opacity plus a small move; leaving is shorter. Shared strings for this are in `ds/styles.ts` (`popMotion`, `riseIn`, `press`, `stateMotion`).

## Mechanics

- Join classes with `cx` from `@/ds/cx` (it knows our text styles). No string concatenation.
- Behaviour and keyboard support come from `react-aria-components`. Style its states with `data-hovered:`, `data-pressed:`, `data-selected:`, `data-focus-visible:`, `data-disabled:`; use `focusRing` from `ds/styles.ts` for the focus ring.
- Icons come from `@remixicon/react`, passed as component references (`icon={RiAddLine}`).
- Use logical styles (`ms`/`me`, `ps`/`pe`, `start`/`end`, `text-start`, `border-s`) and mirror direction glyphs with `rtl:-scale-x-100`.
- Icon-only controls need a `label`; hit areas are at least 40px on touch.

## Checking

- `npm run storybook` and open http://127.0.0.1:6006. Check both themes and the Accessibility panel.
- `npx tsc --noEmit -p .`, `npx vitest run`, `npx vite build`.
